import { faBug } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import Badge from '@/elements/data-display/Badge.tsx';
import type { Entry } from './lib/types.ts';
import { parseCrash } from './lib/crash.ts';
import translations from './translations.ts';

export default function CrashSummary({ entries }: { entries: Entry[] }) {
  const { t } = translations.useTranslations();
  const crash = parseCrash(entries);
  if (!crash.description && !crash.exception) return null;

  return (
    <div className='lectern-problem lectern-problem-error lectern-crash'>
      <FontAwesomeIcon fixedWidth className='lectern-problem-icon' icon={faBug} />
      <div className='lectern-problem-body'>
        <p className='lectern-problem-message'>{crash.description ?? crash.exception}</p>
        {crash.description && crash.exception && <p className='lectern-problem-exception'>{crash.exception}</p>}
        <div className='lectern-problem-info'>
          {crash.suspects.length > 0 && <span>{t('crash.suspects', {})}:</span>}
          {crash.suspects.map((name) => (
            <Badge key={name} size='sm' color='red' variant='light' tt='none'>
              {name}
            </Badge>
          ))}
          {crash.minecraft && <span>{t('crash.minecraft', { version: crash.minecraft })}</span>}
          {crash.java && <span>{t('crash.java', { version: crash.java.split(',')[0] })}</span>}
          {crash.time && <span>{crash.time}</span>}
        </div>
      </div>
    </div>
  );
}
