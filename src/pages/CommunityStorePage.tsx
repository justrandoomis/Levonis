/**
 * /community/store/:id on the MAIN site — the subdomain-free way into a shop
 * (§57), kept working forever for old links, shared messages and QR codes.
 *
 * The id in the wild is heterogeneous: the community directory and the
 * followed-stores list navigate by MERCHANT id, request offers link by store
 * SLUG, and chat share-cards carry a STORE id. The server resolves all three
 * (slug first, then the id endpoint that accepts either id), and the page
 * shows the community profile first. Linked creators also open it at /u/:username.
 * The shop link preserves access to the merchant’s standalone design.
 *
 * A merchant from the pre-store era can hold a community profile with no
 * `merchant_stores` row at all — nothing to resolve. They still get the SAME
 * reference profile: a synthetic store view is assembled from their real
 * community data (name, avatar, bio, followers, their legacy products,
 * joined date) and rendered in profile-only mode, where the primary action
 * is the pinned «مراسلة» conversation. A missing profile and a temporary
 * failure are distinct outcomes of this same read.
 */

import React, { Suspense, useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { storefrontApi } from '../lib/storefrontApi';
import type { MerchantStore as StoreShape, MerchantProduct } from '../lib/merchant';
import Storefront from './Storefront';
import type { StorefrontStore } from '../components/storefront/types';
import { useAuth } from '../AuthContext';
import { useGoBack } from '../lib/useGoBack';
import { useLanguage } from '../LanguageContext';
import { useStore } from '../StoreContext';
import { storeTransfer } from './community/storeTransfer';
import StoreUnavailable from '../components/merchant/StoreUnavailable';

/**
 * «متاجر مشابهة» — other visible stores of the same governorate or trade
 * (Phase 3), a lazy rail under the profile. It is handed to Storefront as its
 * `footer`, so it is drawn INSIDE the store's theme island (`[data-store-theme]`,
 * StoreRenderer) and wears the store's tokens — never a cream rail under a
 * dark shop. This page is not part of the storefront closure
 * (tests/bundleBudget.test.ts measures Storefront and StorefrontProduct,
 * which this page imports, not the reverse), and the rail is a chunk of its
 * own besides.
 */
const RecommendRail = React.lazy(() => import('../components/community/search/RecommendRail'));

/** Levonis suspended this shop: every door answers the same refusal. */
const refused = (e: unknown) => e instanceof ApiError && e.code === 'STORE_UNAVAILABLE';

interface LegacyMerchant {
  id: string;
  user_id: string;
  name: string;
  bio: string | null;
  avatarUrl: string | null;
  verified: boolean;
  approved_provider?: boolean;
  pro_badge?: boolean;
  premium_badge?: boolean;
  created_at: string;
}

interface LegacyStorePayload {
  merchant: LegacyMerchant;
  products: Array<Record<string, unknown>>;
  followers: number;
  following: boolean;
}

/** The reference profile, fed by the community profile's real data. */
function syntheticStore(d: LegacyStorePayload): StoreShape {
  return {
    id: `profile-${d.merchant.id}`,
    merchant_id: d.merchant.id,
    slug: '',
    url: '',
    name: d.merchant.name,
    tagline: '',
    description: d.merchant.bio ?? '',
    logoUrl: d.merchant.avatarUrl,
    bannerUrl: null,
    accent: 'default',
    categories: [],
    governorate: '',
    service_areas: [],
    contact_phone: null,
    business_hours: [],
    policies: {},
    social_links: {},
    accepts_custom_requests: false,
    sells_direct_products: true,
    status: 'active',
    open: true,
    followers: d.followers,
    product_count: d.products.length,
    positive_pct: null,
    deal_count: 0,
    profile_links: [],
    profile_facts: [],
    profile_facts_configured: false,
    created_at: d.merchant.created_at,
    merchant: {
      id: d.merchant.id,
      name: d.merchant.name,
      verified: d.merchant.verified,
      approved_provider: d.merchant.approved_provider,
      pro_badge: d.merchant.pro_badge,
      premium_badge: d.merchant.premium_badge,
      badge: 'new',
      rating: null,
      rating_count: 0,
      completed_orders: 0,
    },
  };
}

function ProfileLinks({ maker, shop }: { maker?: string; shop: string }) {
  const { loc } = useLanguage();
  const chip = 'relative lv-hit inline-flex min-h-9 min-w-0 items-center gap-1.5 rounded-full border border-white/15 px-3 text-white';
  return (
    <nav dir="ltr" className="flex flex-wrap gap-2 mb-2 text-xs" aria-label={loc('روابط المتجر', 'Shop links', 'بەستەرەکانی فرۆشگا')}>
      {maker && (
        <Link data-maker-profile to={`/u/${encodeURIComponent(maker)}?tab=projects`} className={chip}>
          <bdi className="truncate">@{maker}</bdi>
          <span className="shrink-0">{loc('ملف الصانع', 'Maker profile', 'پرۆفایلی دروستکەر')}</span>
        </Link>
      )}
      <a data-shop-site href={shop} className={chip}>
        {loc('زيارة المتجر', 'Visit shop', 'سەردانی فرۆشگا')}
      </a>
    </nav>
  );
}

export default function CommunityStorePage({ profileSlug, maker }: { profileSlug?: string; maker?: string }) {
  const { id = profileSlug } = useParams<{ id: string }>();
  const { user } = useAuth();
  const [params] = useSearchParams();
  const full = !profileSlug && params.get('view') === 'shop';
  // Even before effects run, a linked shop must never inherit another
  // merchant's identity, follow state or conversation button.
  return id ? <StoreProfile key={JSON.stringify([id, maker, full, user?.id])} id={id} maker={maker} full={full} /> : <StoreUnavailable />;
}

function StoreProfile({ id, maker, full }: { id: string; maker?: string; full: boolean }) {
  const { loc } = useLanguage();
  const { mainSite } = useStore();
  const goBack = useGoBack('/community?tab=merchants');
  const [attempt, setAttempt] = useState(0);
  const [missing, setMissing] = useState(false);
  const [store, setStore] = useState<StorefrontStore | null>(null);
  const [profileProducts, setProfileProducts] = useState<MerchantProduct[] | null>(null);
  const [loading, setLoading] = useState(true);
  // A suspended shop says «غير متاح» here too. It fell through every door to
  // the legacy page, which asked a fourth time and drew an empty profile.
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    let alive = true;
    storefrontApi
      .store(id)
      .catch((e: unknown) => {
        if (refused(e)) throw e;
        return storefrontApi.storeById(id);
      })
      .then((d) => {
        if (!alive) return;
        // The community profile has a fixed product-first layout. Keep the
        // merchant's published design available on its own validated address.
        const site = storeTransfer(d.store, mainSite, window.location);
        const path = '/community/store/' + encodeURIComponent(d.store.slug);
        if (full && site) {
          window.location.replace(site);
          return;
        }
        setStore(full ? d.store : {
          ...d.store,
          layout: null,
          url: window.location.origin + (maker ? '/u/' + encodeURIComponent(maker) : path),
          accent: 'default',
          communityLinks: <ProfileLinks maker={maker} shop={site || path + '?view=shop'} />,
        });
        setLoading(false);
      })
      .catch(async (e: unknown) => {
        // A refused storefront is still asked of the in-community profile once: a
        // community DEMO shop (worker/lib/communityDemo.ts) has no public storefront
        // but is served there to whoever may enter the community. Every other refused
        // shop is refused there too, and stays «غير متاح» whatever that answer is.
        if (!alive) return;
        const storefrontRefused = refused(e);
        // No store row — assemble the profile-only view from community data.
        try {
          const d = await api.get<LegacyStorePayload>(`/api/community/store/${encodeURIComponent(id)}`);
          if (!alive) return;
          setStore(syntheticStore(d));
          setProfileProducts((d.products ?? []) as unknown as MerchantProduct[]);
        } catch (legacy) {
          // A suspended merchant with no store row is refused here.
          if (alive && (storefrontRefused || refused(legacy))) setUnavailable(true);
          else if (alive) setMissing(e instanceof ApiError && e.status === 404 && legacy instanceof ApiError && legacy.status === 404);
        }
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [id, attempt, mainSite, maker, full]);

  if (loading) {
    return (
      // The shell's canvas (and its light) until the store's own island
      // arrives: `bg-black` here was the same colour with the light painted out.
      <div role="status" aria-label={loc('جارٍ تحميل المتجر', 'Loading store', 'فرۆشگا بار دەکرێت')} className="min-h-screen flex items-center justify-center">
        <Loader2 className="w-6 h-6 text-gold animate-spin" />
      </div>
    );
  }
  if (unavailable) return <StoreUnavailable />;
  return store ? (
    <Storefront
      store={store}
      profileProducts={profileProducts ?? undefined}
      footer={
        <Suspense fallback={null}>
          <RecommendRail anchor={`store:${store.merchant_id}`} kind="stores" className="sf-col mt-8 px-4 @min-[40rem]:px-6" />
        </Suspense>
      }
    />
  ) : (
    <div className="min-h-screen flex flex-col items-center justify-center gap-4 p-6 text-center">
      <div role="alert" className="font-bold text-text-primary">
        {missing
          ? loc('المتجر غير موجود', 'Store not found', 'فرۆشگا نەدۆزرایەوە')
          : loc('تعذّر تحميل المتجر', 'Could not load the store', 'بارکردنی فرۆشگا سەرکەوتوو نەبوو')}
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        {!missing && (
          <button
            className="lv-button lv-button-primary px-6"
            onClick={() => {
              setLoading(true);
              setAttempt((n) => n + 1);
            }}
          >
            {loc('حاول مجددًا', 'Try again', 'دووبارە هەوڵ بدەوە')}
          </button>
        )}
        <button className="lv-button lv-button-secondary px-6" onClick={goBack}>
          {loc('رجوع', 'Back', 'گەڕانەوە')}
        </button>
      </div>
    </div>
  );
}
