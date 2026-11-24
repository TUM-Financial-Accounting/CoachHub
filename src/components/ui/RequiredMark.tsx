import { useTranslation } from 'react-i18next';

export function RequiredMark({ descriptionId }: { descriptionId?: string }) {
  const { t } = useTranslation();
  const label = t('common.requiredField');
  return (
    <>
      <span aria-hidden="true" title={label} className="ml-1 font-bold text-rose-600 dark:text-rose-400">*</span>
      {descriptionId && <span id={descriptionId} className="sr-only">{label}</span>}
    </>
  );
}
