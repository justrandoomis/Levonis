/**
 * «تقرير الفحص قبل الشحن» on the customer's order page (service funds stage 2, owner spec §6; DECISIONS row 373): the
 * passing report of the printer's pre-shipping inspection — every checklist item, the printer's photos and the test
 * print, the serial, the inspector's notes, and that the test object travels in the shipment. Its own lazy chunk: only
 * an order with an inspected printer loads it. A failed attempt, the defects and who inspected stay internal.
 */
import { Check, ClipboardCheck, Package } from 'lucide-react';
import type { CustomerInspectionReport } from '../../lib/api';
import { cm, itemWord } from '../../lib/commissionStrings';

export default function InspectionReport({ report, loc, formatDay }: {
  report: CustomerInspectionReport;
  loc: (ar: string, en: string, ckb?: string) => string;
  formatDay: (iso: string) => string;
}) {
  const photos = report.photos.filter((p) => p.kind !== 'video');
  const video = report.photos.find((p) => p.kind === 'video');
  return (
    <section className="lv-well rounded-md p-3 text-sm" data-inspection-report={report.order_item_id}>
      <h4 className="flex items-center gap-2 text-[13px] font-bold text-text-primary">
        <ClipboardCheck className="w-4 h-4 text-success" aria-hidden="true" />
        {cm(loc, 'reportTitle')}
      </h4>
      <p className="mt-1 text-[12px] text-text-secondary">{cm(loc, 'reportHint')} · {cm(loc, 'inspectedOn', { d: formatDay(report.inspected_at) })}</p>
      <ul className="mt-2 grid grid-cols-1 gap-1 sm:grid-cols-2" aria-label={cm(loc, 'reportTitle')}>
        {report.checklist.map((c) => (
          <li key={c.key} className="flex items-center gap-1.5 text-[12.5px] text-text-primary">
            <Check className="w-3.5 h-3.5 shrink-0 text-success" aria-hidden="true" />
            <span>{itemWord(loc, c.key)}</span>
          </li>
        ))}
      </ul>
      {photos.length > 0 && (
        <div className="mt-3 grid grid-cols-3 gap-2" data-inspection-photos>
          {photos.map((p) => (
            <a key={p.url} href={p.url} target="_blank" rel="noopener noreferrer" className="block overflow-hidden rounded-md border border-border-subtle">
              <img src={p.url} alt={p.kind === 'test_print' ? cm(loc, 'photoTest') : cm(loc, 'photosPrinter')} loading="lazy" decoding="async" className="aspect-square w-full object-cover" />
            </a>
          ))}
        </div>
      )}
      {video && (
        <p className="mt-2 text-[12px]"><a className="font-bold underline" href={video.url} target="_blank" rel="noopener noreferrer">{cm(loc, 'video')}</a></p>
      )}
      <dl className="mt-3 space-y-1 text-[12.5px]">
        {report.serial && (
          <div className="flex flex-wrap gap-1"><dt className="text-text-secondary">{cm(loc, 'serial')}:</dt><dd className="font-bold" dir="ltr"><bdi>{report.serial}</bdi></dd></div>
        )}
        {report.notes && (
          <div><dt className="text-text-secondary">{cm(loc, 'notes')}:</dt><dd className="whitespace-pre-wrap break-words text-text-primary">{report.notes}</dd></div>
        )}
      </dl>
      {report.test_object_included && (
        <p className="mt-3 flex items-start gap-1.5 rounded-md bg-surface-selected px-2 py-1.5 text-[12.5px] font-bold text-text-primary" data-inspection-test-object>
          <Package className="mt-0.5 w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          {cm(loc, 'testIncluded')}
        </p>
      )}
    </section>
  );
}
