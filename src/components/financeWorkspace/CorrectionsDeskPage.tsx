import { useLanguage } from '../../LanguageContext';
import { Surface } from './ui';
import { cds } from './correctionsStrings';
import CorrectionProposalForm from './CorrectionProposalForm';

/**
 * The admin tab «اقتراح تصحيح» (money-fix stage F5; DECISIONS row 402): a financial admin proposes a correction of the
 * books and follows their own proposals. No figure of the shop's profit is read here; the owner decides elsewhere.
 * Loaded through FinanceWorkspace.tsx (its re-export), so the workspace's one scoped stylesheet styles it too.
 */
export default function CorrectionsDeskPage() {
  const { loc, dir } = useLanguage();
  return <div className="fw" dir={dir} data-corrections-desk>
    <Surface title={cds(loc, 'propose')}><CorrectionProposalForm /></Surface>
  </div>;
}
