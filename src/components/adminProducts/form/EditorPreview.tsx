import { useState } from 'react';
import { ChevronLeft, ChevronRight, ImagePlus, Images, Pencil } from 'lucide-react';
import { useLanguage } from '../../../LanguageContext';
import SafeImage from '../../ui/SafeImage';
import type { FormImage } from './model';

interface PreviewProps {
  images: FormImage[];
  name: string;
  sku: string | null;
  price: string;
  onJump: (section: number) => void;
}

/** The preview never reorders the saved gallery or changes the primary image. */
export default function EditorPreview({ images, name, sku, price, onJump }: PreviewProps) {
  const { dir, loc } = useLanguage();
  const [selected, setSelected] = useState<string | null>(null);
  const pictures = images.filter((photo) => photo.url.trim());
  const photo = pictures.find((p) => p.id === selected) ?? pictures.find((p) => p.is_primary) ?? pictures[0];
  const index = pictures.indexOf(photo);
  const move = (step: number) => setSelected(pictures[(index + step + pictures.length) % pictures.length].id);
  const Next = dir === 'rtl' ? ChevronLeft : ChevronRight;
  const Previous = dir === 'rtl' ? ChevronRight : ChevronLeft;
  const gallery = loc('تعديل الصور', 'Edit images', 'دەستکاری وێنەکان');
  const add = loc('إضافة صورة', 'Add image', 'وێنە زیاد بکە');

  return (
    <section className="adm-pe-preview" aria-label={loc('معاينة المنتج', 'Product preview', 'پێشبینینی بەرهەم')}>
      <div className="adm-pe-stage">
        {photo ? (
          <>
            <SafeImage src={photo.url} alt={photo.alt_en || name} fit="contain" eager
              sizes="(max-width: 980px) 80px, 330px" naturalWidth={photo.width}
              bgClassName="bg-transparent" className="h-full w-full" />
            {pictures.length > 1 && (
              <div className="adm-pe-pager">
                <button type="button" onClick={() => move(-1)} aria-label={loc('الصورة السابقة', 'Previous image', 'وێنەی پێشوو')}>
                  <Previous size={17} aria-hidden />
                </button>
                <span dir="ltr" aria-live="polite">{index + 1} / {pictures.length}</span>
                <button type="button" onClick={() => move(1)} aria-label={loc('الصورة التالية', 'Next image', 'وێنەی دواتر')}>
                  <Next size={17} aria-hidden />
                </button>
              </div>
            )}
          </>
        ) : (
          <button type="button" className="adm-pe-empty" aria-label={add} onClick={() => onJump(6)}>
            <ImagePlus size={28} aria-hidden /><span>{add}</span>
          </button>
        )}
      </div>
      <div className="adm-pe-caption">
        <div className="adm-pe-name">
          <button type="button" onClick={() => onJump(2)} title={loc('تعديل الاسم', 'Edit name', 'دەستکاری ناو')}>
            <bdi>{name.trim() || loc('منتج بلا اسم', 'Untitled product', 'بەرهەمی بێ ناو')}</bdi>
          </button>
          {sku && <span className="adm-pe-sku"><bdi dir="ltr">SKU · {sku}</bdi></span>}
        </div>
        <button type="button" className="adm-pe-price" onClick={() => onJump(3)}
          title={loc('تعديل الأسعار', 'Edit prices', 'دەستکاری نرخەکان')}>
          <bdi>{price}</bdi><Pencil size={13} aria-hidden />
        </button>
      </div>
      {photo && (
        <button type="button" className="adm-pe-gallery" aria-label={gallery} onClick={() => onJump(6)}>
          <Images size={17} aria-hidden /><span>{gallery}</span>
        </button>
      )}
    </section>
  );
}
