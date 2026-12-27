import React from 'react';
import { useLanguage } from '../../LanguageContext';
import { FACTOR_LABELS, type Score } from '../../../packages/pricing/src/tradeIn';

export const BODY_FACTORS = ['cleanliness', 'exterior', 'scratches'] as const;
type Grade = (typeof BODY_FACTORS)[number] | 'accessory_condition';

/** Describe the visible state of one part. The housing grade excludes scratches. */
export function ConditionGrade({ factor, value, onChange }: { factor: Grade; value: Score; onChange: (score: Score) => void }) {
  const { loc } = useLanguage();
  const label = FACTOR_LABELS[factor];
  const descriptions = {
    cleanliness: [
      loc('أوساخ متراكمة', 'Heavy buildup', 'پیسیی کەڵەکەبوو'),
      loc('اتساخ واضح', 'Heavy dirt', 'پیسیی دیار'),
      loc('بعض الأوساخ', 'Some dirt', 'هەندێک پیسی'),
      loc('غبار خفيف', 'Light dust', 'تۆزی کەم'),
      loc('نظيف تماماً', 'Spotless', 'تەواو پاک'),
    ],
    exterior: [
      loc('كسر كبير', 'Major break', 'شکانی گەورە'),
      loc('تشقّق', 'Cracked', 'درزی هەیە'),
      loc('انبعاج واضح', 'Dented', 'قووپاوەتەوە'),
      loc('أثر خفيف', 'Minor wear', 'شوێنەواری کەم'),
      loc('سليم كالجديد', 'Like new', 'وەک نوێ'),
    ],
    scratches: [
      loc('عميقة وكثيرة', 'Many deep marks', 'زۆر و قووڵ'),
      loc('عميقة', 'Deep scratches', 'ڕووشانی قووڵ'),
      loc('سطحية واضحة', 'Visible scuffs', 'ڕووشانی دیار'),
      loc('خفيفة جداً', 'Faint marks', 'زۆر کەم'),
      loc('بلا خدوش', 'No scratches', 'بێ ڕووشان'),
    ],
    accessory_condition: [
      loc('لا تعمل', 'Not working', 'کار ناکەن'),
      loc('تحتاج إصلاحاً', 'Need repair', 'چاککردنەوەیان دەوێت'),
      loc('مستهلكة', 'Worn', 'بەکارچوو'),
      loc('حالة جيدة', 'Good', 'باش'),
      loc('كالجديدة', 'Like new', 'وەک نوێ'),
    ],
  }[factor];
  return (
    <label className="grid grid-cols-3 items-center gap-2 text-[13px] font-semibold text-text-secondary">
      <span>{factor === 'exterior' ? loc('الهيكل', 'Housing', 'لاشە') : loc(label.ar, label.en, label.ckb)}</span>
      <select className="lv-input col-span-2 min-w-0" data-grade={factor} value={value} onChange={(e) => onChange(Number(e.target.value) as Score)}>
        {([5, 4, 3, 2, 1] as const).map((score) => (
          <option key={score} value={score}>{descriptions[score - 1]}</option>
        ))}
      </select>
    </label>
  );
}
