import { Tag } from 'primereact/tag'

interface SampleDataNoticeProps {
  /** What the sample is, e.g. "headlines" or "sentiment scores". */
  what?: string
  className?: string
}

/**
 * Marks content that does not come from a live source or the model:
 * hard-coded examples, or generated numbers shown when no data provider is
 * configured. Anything rendered from sample data shows this tag.
 */
export const SampleDataNotice = ({
  what = 'data',
  className,
}: SampleDataNoticeProps) => (
  <Tag
    value="Sample data"
    severity="warning"
    icon="pi pi-info-circle"
    role="note"
    data-testid="sample-data-notice"
    title={`These ${what} are examples, not live market data.`}
    aria-label={`Sample data: these ${what} are examples, not live market data.`}
    className={className}
  />
)
