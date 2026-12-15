import { INSIGHT_DISCLAIMER } from '@/lib/insight-schema'

interface InsightDisclaimerProps {
  className?: string
}

/** The notice that accompanies every AI or rule-generated "insight" in the UI. */
export const InsightDisclaimer = ({ className }: InsightDisclaimerProps) => (
  <p
    role="note"
    data-testid="insight-disclaimer"
    className={`text-xs mt-3 mb-0 ${className || 'text-500'}`}
  >
    <i className="pi pi-info-circle mr-1" aria-hidden="true"></i>
    {INSIGHT_DISCLAIMER}
  </p>
)
