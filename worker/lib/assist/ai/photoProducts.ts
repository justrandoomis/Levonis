import { callTool } from '../registry';
import { searchPhoto } from '../../search/photoCatalog';
import { ERROR_CODE_MENTION } from './claude';
import type { Context } from 'hono';
import type { AppContext } from '../../types';
import type { CardRenderer, Viewer } from '../types';
import { photoOf } from '../../search/imageSearch';

const COPY = {
  ar: {
    same: 'هذا أقرب تطابق للصورة في متجرنا. تأكد من الموديل والخيارات في صفحة المنتج.',
    similar: 'هذه منتجات مشابهة للصورة. ما أقدر أؤكد أنها نفس الموديل.',
    missing: 'ما لقيت تطابق واضح بالصورة. أرسل اسم الموديل أو صورة أقرب للملصق والباركود.',
  },
  en: {
    same: 'This is the closest match in our shop. Check the model and options on the product page.',
    similar: 'These look similar. I could not confirm the exact model.',
    missing: 'I could not match this photo. Send the model name or a close-up of the label and barcode.',
  },
  ckb: {
    same: 'ئەمە نزیکترین هاوتای وێنەکەیە لە فرۆشگاکەمان. مۆدێل و بژاردەکان لە لاپەڕەی بەرهەمەکە بپشکنە.',
    similar: 'ئەم بەرهەمانە هاوشێوەن. نەمتوانی دڵنیا بمەوە کە هەمان مۆدێلن.',
    missing: 'هاوتایەکی ڕوونم نەدۆزییەوە. ناوی مۆدێل یان وێنەیەکی نزیک لە لیبڵ و بارکۆدەکە بنێرە.',
  },
};

// A bare photo normally asks for a product. During troubleshooting it is
// evidence of the fault unless the customer explicitly asks to shop.
const TASK = /عطل|مشكلة|مشكله|خرب|خطأ|خطا|شلون|كيف|صلح|ترجم|اشرح|ضمان|صيانة|صيانه|توصيل|طلبي|فاتورة|وصل دفع|بدّل|ارجع|أرجع|هەڵە|کێشە|وەرگێڕان|\b(?:error|fault|fix|broken|how to|translate|warranty|receipt|invoice|track|order|troubleshoot|explain|repair)\b/i;
const SHOPPING = /سعر|بيش|بكم|شكد|متوفر|موجود|عدكم|عندك|نفس|مثل|اشتري|أشتري|دورلي|ابحث|أبحث|بديل|منتج|هاوشێوە|هەمان|نرخ|بەردەست|\b(?:price|how much|cost|stock|sell|buy|shop|find|search|same|similar|available|product)\b/i;
const ITEM = /^(?:(?:شنو|ما هو|ما هي|شوفلي|شوف لي|أريد|اريد|أبي|ابغى|اسم|نوع)\s*)?(?:هذا|هذه|هاي|هذي|هاذ|ذا|ذني|هذني|هاذي|القطعة|القطعه|الصورة|الصوره)(?:\s+شنو)?$|^(?:what(?: is|['’]s) |i want )?(?:this|these)(?: one)?$|^ئەمە چییە$/i;
const MODEL = /^(?:[a-z0-9-]+\s+){0,4}(?=[a-z0-9-]*[a-z])(?=[a-z0-9-]*\d)[a-z0-9-]+(?:\s+(?:mini|pro|combo|max|plus|lite|carbon))*$/i;

export function wantsPhotoProducts(text: string, troubleshooting: boolean): boolean {
  const caption = text.replace(/[؟?!.،]+$/g, '').trim();
  if (!caption) return !troubleshooting;
  if (ERROR_CODE_MENTION.test(caption) || TASK.test(caption)) return false;
  return SHOPPING.test(caption) || (!troubleshooting && (ITEM.test(caption) || MODEL.test(caption)));
}

/** The photo engine offers only listed ids. Rehydrate with the assistant's
 * viewer and mapper so bundle paths, price labels and follow-ups match chat. */
export async function photoProducts(
  c: Context<AppContext>,
  viewer: Viewer,
  raw: unknown,
  renderer: CardRenderer,
  photoCode?: unknown
) {
  const photo = photoOf(raw);
  if (!photo) return null;
  const bytes = Uint8Array.from(atob(photo.data), v => v.charCodeAt(0));
  const found = await searchPhoto(c, bytes, photo.mime, photoCode);
  const copy = COPY[viewer.locale];
  const ids = found.items.map(item => String(item.product.id));
  if (ids.length) {
    const items = await callTool('catalog.byIds', c.env.DB, viewer, { ids });
    if (items.ok && items.data.length) {
      const cards = items.data.map(({ id, card, row }) => {
        const hit = found.items.find(item => item.product.id === id);
        return renderer.card(viewer.locale, hit?.product ?? card, row, hit?.selection);
      });
      return { intent: 'product_search', text: found.status === 'match' ? copy.same : copy.similar, cards };
    }
  }
  return { intent: 'product_search', text: copy.missing };
}
