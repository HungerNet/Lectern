import { faCircleCheck, faCircleXmark, faCopy, faTriangleExclamation } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import ActionIcon from '@/elements/buttons/ActionIcon.tsx';
import Button from '@/elements/buttons/Button.tsx';
import Badge from '@/elements/data-display/Badge.tsx';
import EmptyState from '@/elements/feedback/EmptyState.tsx';
import { handleRawCopyToClipboard } from '@/lib/clipboard/copy.ts';
import { redactConsoleLine } from '@/lib/network/redact.ts';
import { useRedactAddresses } from '@/plugins/privacy/useRedactAddresses.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import type { Problem } from './lib/problems.ts';
import { toText } from './lib/entry.ts';
import translations from './translations.ts';

interface Props {
  problems: Problem[];
  onShow: (line: number) => void;
  onShowAll: (problem: Problem) => void;
}

export default function ProblemsView({ problems, onShow, onShowAll }: Props) {
  const { t, tItem } = translations.useTranslations();
  const { addToast } = useToast();
  const [redact] = useRedactAddresses();
  const visible = (text: string) => (redact ? redactConsoleLine(text) : text);

  if (problems.length === 0) {
    return (
      <div className='lectern-notice'>
        <EmptyState
          flush
          icon={faCircleCheck}
          title={t('empty.noProblems', {})}
          description={t('empty.noProblemsDescription', {})}
        />
      </div>
    );
  }

  return (
    <ul className='lectern-problems'>
      {problems.map((problem) => (
        <li key={problem.key} className={`lectern-problem lectern-problem-${problem.level}`}>
          <FontAwesomeIcon
            fixedWidth
            className='lectern-problem-icon'
            icon={problem.level === 'error' ? faCircleXmark : faTriangleExclamation}
          />
          <div className='lectern-problem-body'>
            <p className='lectern-problem-message'>{visible(problem.message)}</p>
            {problem.exception && problem.exception !== problem.message && (
              <p className='lectern-problem-exception'>{visible(problem.exception)}</p>
            )}
            <div className='lectern-problem-info'>
              {problem.culprit && (
                <Badge size='sm' variant='light' tt='none'>
                  {t('problems.from', { name: problem.culprit })}
                </Badge>
              )}
              {problem.count > 1 && <strong>{t('problems.repeated', { times: tItem('time', problem.count) })}</strong>}
              {problem.first.time && (
                <span>
                  {t(problem.count > 1 ? 'problems.firstSeen' : 'problems.seen', { time: problem.first.time })}
                </span>
              )}
              {problem.count > 1 && problem.last.time && (
                <span>{t('problems.lastSeen', { time: problem.last.time })}</span>
              )}
            </div>
          </div>
          <div className='lectern-problem-actions'>
            {problem.count > 1 && (
              <Button size='xs' variant='subtle' onClick={() => onShowAll(problem)}>
                {t('problems.showAll', {})}
              </Button>
            )}
            <Button size='xs' variant='default' onClick={() => onShow(problem.last.line)}>
              {t('viewer.showInLog', {})}
            </Button>
            <ActionIcon
              size='md'
              variant='default'
              aria-label={t('viewer.copy', {})}
              title={t('viewer.copy', {})}
              onClick={() => handleRawCopyToClipboard(visible(toText(problem.last)), addToast)}
            >
              <FontAwesomeIcon icon={faCopy} size='sm' />
            </ActionIcon>
          </div>
        </li>
      ))}
    </ul>
  );
}
