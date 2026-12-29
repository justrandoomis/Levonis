import React, { useState, useEffect } from 'react';
import { useNavigate, useParams, Link } from 'react-router-dom';
import { useLanguage } from '../LanguageContext';
import { api, ApiError, formatIqd } from '../lib/api';
import { useAuth } from '../AuthContext';
import { useSignInPrompt } from '../lib/guest';
import { toast } from '../components/ui/Toast';
import { IconButton } from '../components/ui/Button';
import { forgetAfterFollow, forgetCommunityFeed } from '../components/community/hub/feedCache';
import { useSocial } from '../components/community/social/SocialContext';
import ProMerchantBadge from '../components/merchant/ProMerchantBadge';
import PremiumMemberBadge from '../components/merchant/PremiumMemberBadge';
import {
  ArrowLeft, ArrowRight, Star, Store as StoreIcon, BadgeCheck, Box
} from 'lucide-react';
import VariantImg from '../components/ui/VariantImg';
import { IMAGE_SIZES } from '../../packages/contracts/src/imageSizes';

interface StoreMerchant {
  id: string;
  /** The account behind the store — the only thing /api/chats/open accepts. */
  user_id: string;
  name: string;
  bio: string;
  avatarUrl: string | null;
  verified: boolean;
  pro_badge?: boolean;
  premium_badge?: boolean;
  created_at: string;
}

interface StoreProduct {
  id: string;
  slug: string;
  name: string;
  name_ar: string;
  images: string[];
  price_iqd: number;
  original_price_iqd: number | null;
  created_at: string;
}

export default function MerchantStore() {
  const navigate = useNavigate();
  const { isAuthenticated } = useAuth();
  const { signIn } = useSignInPrompt();
  const social = useSocial(false);
  const { id } = useParams();
  const { dir, lang, loc } = useLanguage();
  const [activeTab, setActiveTab] = useState('products');
  const [merchant, setMerchant] = useState<StoreMerchant | null>(null);
  const [products, setProducts] = useState<StoreProduct[]>([]);
  const [followers, setFollowers] = useState(0);
  const [isFollowing, setIsFollowing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [followBusy, setFollowBusy] = useState(false);
  const [messageBusy, setMessageBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    api
      .get<{ merchant: StoreMerchant; products: StoreProduct[]; followers: number; following: boolean }>(
        `/api/community/store/${id}`
      )
      .then((data) => {
        if (cancelled) return;
        setMerchant(data.merchant);
        setProducts(data.products || []);
        setFollowers(data.followers || 0);
        setIsFollowing(!!data.following);
      })
      // Worded at render time, in the reader's current language.
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(err ?? new Error('load failed'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [id]);

  /**
   * Opens (or re-opens) the direct conversation with this merchant.
   *
   * The endpoint is idempotent for a pair — it returns the existing GENERAL
   * thread rather than creating a second one, and it will not hand back an
   * order thread as if it were a direct message — so tapping twice cannot
   * fork the conversation.
   */
  const openChat = async () => {
    if (messageBusy || !merchant?.user_id) return;
    setMessageBusy(true);
    try {
      const { chatId } = await (await import('../lib/chatAccount')).chatApi.post<{ chatId: string }>('/api/chats/open', { userId: merchant.user_id });
      navigate(`/chat/${chatId}`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        navigate(`/auth?next=${encodeURIComponent(`/community/store/${merchant.id}`)}`);
        return;
      }
      // Said, not swallowed (the console was the only place it went).
      // OWNER: Sorani to be written by hand.
      toast.error(loc('تعذّر فتح المحادثة — حاول مجددًا.', 'Could not open the conversation — try again.'));
    } finally {
      setMessageBusy(false);
    }
  };

  const toggleFollow = async () => {
    if (followBusy || !merchant) return;
    // Following a shop needs an account. Asking the server first only earns a
    // 401 and then dumps the visitor on a sign-in page with no way back to the
    // shop they were looking at.
    if (!isAuthenticated) {
      signIn();
      return;
    }
    setFollowBusy(true);
    try {
      if (isFollowing) {
        await api.delete(`/api/community/store/${merchant.id}/follow`);
        setIsFollowing(false);
        setFollowers((n) => Math.max(0, n - 1));
      } else {
        await api.post(`/api/community/store/${merchant.id}/follow`);
        setIsFollowing(true);
        setFollowers((n) => n + 1);
      }
      forgetCommunityFeed('merchants');
      forgetAfterFollow();
      social.setFollowingStore(merchant.id, !isFollowing);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        signIn();
      } else {
        // OWNER: Sorani to be written by hand.
        toast.error(
          err instanceof ApiError && err.code === 'CANNOT_FOLLOW_OWN_STORE'
            ? loc('هذا متجرك — لا تحتاج إلى متابعته.', 'This is your store — no need to follow it.')
            : loc('تعذّر تحديث المتابعة. حاول مرة أخرى.', 'Could not update the follow. Try again.')
        );
      }
    } finally {
      setFollowBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-black flex items-center justify-center">
        <div className="w-6 h-6 border-2 border-olive border-t-transparent rounded-full animate-spin"></div>
      </div>
    );
  }

  if (loadError || !merchant) {
    return (
      <div className="min-h-screen bg-black text-text-primary flex flex-col items-center justify-center gap-4 p-8">
        <StoreIcon className="w-14 h-14 text-text-muted" />
        <p className="text-text-secondary text-center">
          {!loadError || (loadError instanceof ApiError && loadError.status === 404)
            ? dir === 'rtl' ? 'المتجر غير موجود' : 'Store not found'
            : (loadError instanceof ApiError && loadError.message) || (dir === 'rtl' ? 'تعذر تحميل المتجر' : 'Failed to load store')}
        </p>
        <button onClick={() => navigate(-1)} className="lv-button lv-button-secondary px-6">
          {dir === 'rtl' ? 'رجوع' : 'Go Back'}
        </button>
      </div>
    );
  }

  const joined = merchant.created_at
    ? new Date(merchant.created_at).toLocaleDateString(lang === 'ar' ? 'ar' : 'en-US', { year: 'numeric', month: 'long' })
    : null;

  return (
    <div className="w-full min-h-screen bg-black text-text-primary font-sans">
      {/* Header */}
      <div className="fixed top-0 left-0 right-0 z-50 bg-black px-4 py-3 flex items-center justify-between">
        <IconButton
          variant="secondary"
          onClick={() => {
            navigate(-1);
          }}
          label={loc('رجوع', 'Back', 'گەڕانەوە')}
          icon={dir === 'rtl' ? <ArrowRight className="w-5 h-5" /> : <ArrowLeft className="w-5 h-5" />}
        />
      </div>

      <div className="px-5 pt-[76px] pb-32">
        {/* Profile Info */}
        <div className="flex items-center gap-4 mb-4">
          <div className="w-20 h-20 rounded-full overflow-hidden bg-surface border border-border-subtle flex items-center justify-center shrink-0">
            {merchant.avatarUrl ? (
              <VariantImg sizes="80px" referrerPolicy="no-referrer" src={merchant.avatarUrl} alt={merchant.name} className="w-full h-full object-cover" />
            ) : (
              <StoreIcon className="w-8 h-8 text-text-muted" />
            )}
          </div>
          <div className="relative z-0">
            <div className="flex items-center gap-2">
              <h1 className="text-2xl font-bold">{merchant.name}</h1>
              {merchant.verified && <BadgeCheck className="w-5 h-5 text-gold" />}
              {merchant.pro_badge && <ProMerchantBadge />}
              {merchant.premium_badge && <PremiumMemberBadge />}
            </div>
            {joined && (
              <p className="text-text-secondary text-sm">{dir === 'rtl' ? 'انضم في' : 'Joined'} {joined}</p>
            )}
          </div>
        </div>

        {merchant.bio && <h2 className="text-lg font-medium mb-3 text-text-primary">{merchant.bio}</h2>}

        <div className="flex items-center gap-1 text-sm font-medium mb-6 text-text-secondary">
          <span>{followers} {dir === 'rtl' ? 'متابعين' : 'followers'}</span>
          <span className="text-text-muted mx-1">·</span>
          <span>{products.length} {dir === 'rtl' ? 'منتجات' : 'products'}</span>
        </div>

        {/* Action Buttons */}
        <div className="flex items-center gap-2 mb-8">
          <button
            onClick={toggleFollow}
            disabled={followBusy}
            className={`lv-button flex-1 ${isFollowing ? 'lv-button-secondary' : 'lv-button-primary'}`}
          >
            {isFollowing ? (dir === 'rtl' ? 'تمت المتابعة' : 'Following') : (dir === 'rtl' ? 'متابعة' : 'Follow')}
          </button>
          {/* Was disabled with "قريباً" on it. Direct chats have existed
              since the first migration; nothing was wired to open one. */}
          <button
            type="button"
            onClick={() => void openChat()}
            disabled={messageBusy || !merchant.user_id}
            className="lv-button lv-button-secondary flex-1"
          >
            {messageBusy ? (dir === 'rtl' ? 'جارٍ الفتح…' : 'Opening…') : dir === 'rtl' ? 'مراسلة' : 'Message'}
          </button>
        </div>

        {/* Tabs */}
        <div className="flex border-b border-border-subtle mb-6 overflow-x-auto hide-scrollbar sticky top-[60px] z-40 bg-black pt-2">
          <button
            onClick={() => setActiveTab('products')}
            className={`flex-none px-4 pb-3 text-center font-bold text-sm border-b-2 transition-colors flex items-center justify-center gap-2 ${activeTab === 'products' ? 'border-text-primary text-text-primary' : 'border-transparent text-text-muted hover:text-text-secondary'}`}
          >
            {dir === 'rtl' ? 'المنتجات' : 'Products'} <span className={`text-xs px-1.5 py-0.5 rounded-full font-medium ${activeTab === 'products' ? 'bg-surface-selected text-text-primary' : 'bg-surface text-text-secondary'}`}>{products.length}</span>
          </button>
          <button
            onClick={() => setActiveTab('reviews')}
            className={`flex-none px-4 pb-3 text-center font-bold text-sm border-b-2 transition-colors ${activeTab === 'reviews' ? 'border-text-primary text-text-primary' : 'border-transparent text-text-muted hover:text-text-secondary'}`}
          >
            {dir === 'rtl' ? 'التقييمات' : 'Reviews'}
          </button>
          <button
            onClick={() => setActiveTab('about')}
            className={`flex-none px-4 pb-3 text-center font-bold text-sm border-b-2 transition-colors ${activeTab === 'about' ? 'border-text-primary text-text-primary' : 'border-transparent text-text-muted hover:text-text-secondary'}`}
          >
            {dir === 'rtl' ? 'حول' : 'About'}
          </button>
        </div>

        {/* Tab Content */}
        <div className="relative z-0">
          {activeTab === 'products' && (
            products.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-16 text-text-muted">
                <Box className="w-12 h-12 mb-3 opacity-40" />
                <p className="text-sm">{dir === 'rtl' ? 'لا توجد منتجات بعد' : 'No products yet'}</p>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-3">
                {products.map((p) => {
                  const firstImage = (p.images && p.images[0]) || null;
                  const name = lang === 'ar' && p.name_ar ? p.name_ar : p.name;
                  return (
                    <Link to={`/product/${p.slug}`} key={p.id} className="bg-surface rounded-xl border border-border-subtle overflow-hidden flex flex-col group shadow-sm hover:bg-surface-raised active:shadow-press transition-colors">
                      <div className="relative aspect-square overflow-hidden bg-surface-raised">
                        {firstImage ? (
                          <VariantImg sizes={IMAGE_SIZES.card} referrerPolicy="no-referrer" src={firstImage} alt={name} className="w-full h-full object-cover" />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-text-muted">
                            <Box className="w-10 h-10" />
                          </div>
                        )}
                      </div>
                      <div className="p-3">
                        <h3 className="text-text-primary font-medium text-sm line-clamp-2 mb-1">{name}</h3>
                        <div className="flex items-baseline gap-2">
                          <div className="text-text-primary font-bold text-sm">{formatIqd(p.price_iqd || 0)}</div>
                          {p.original_price_iqd != null && p.original_price_iqd > p.price_iqd && (
                            <div className="text-text-muted text-xs line-through">{formatIqd(p.original_price_iqd)}</div>
                          )}
                        </div>
                      </div>
                    </Link>
                  );
                })}
              </div>
            )
          )}

          {activeTab === 'reviews' && (
            <div className="flex flex-col items-center justify-center py-16 text-text-muted">
              <Star className="w-12 h-12 mb-3 opacity-40" />
              <p className="text-sm">{dir === 'rtl' ? 'لا توجد تقييمات بعد' : 'No reviews yet'}</p>
            </div>
          )}

          {activeTab === 'about' && (
            <div className="space-y-6">
              <div className="lv-surface p-5">
                <h3 className="font-bold text-text-primary mb-2">{dir === 'rtl' ? 'عن التاجر' : 'About the Merchant'}</h3>
                {merchant.bio ? (
                  <p className="text-sm text-text-secondary leading-relaxed">{merchant.bio}</p>
                ) : (
                  <p className="text-sm text-text-muted">{dir === 'rtl' ? 'لم يضف التاجر وصفاً بعد' : 'This merchant has not added a description yet.'}</p>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                {joined && (
                  <div className="lv-surface p-4 flex flex-col justify-center">
                    <div className="text-text-muted text-xs mb-1">{dir === 'rtl' ? 'انضم' : 'Joined'}</div>
                    <div className="font-bold text-text-primary">{joined}</div>
                  </div>
                )}
                <div className="lv-surface p-4 flex flex-col justify-center">
                  <div className="text-text-muted text-xs mb-1">{dir === 'rtl' ? 'المنتجات' : 'Products'}</div>
                  <div className="font-bold text-text-primary">{products.length}</div>
                </div>
                <div className="lv-surface p-4 flex flex-col justify-center">
                  <div className="text-text-muted text-xs mb-1">{dir === 'rtl' ? 'المتابعون' : 'Followers'}</div>
                  <div className="font-bold text-text-primary">{followers}</div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
