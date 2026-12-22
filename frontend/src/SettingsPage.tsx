import { useQuery } from '@tanstack/react-query';
import { Fragment, useEffect, useState } from 'react';
import { httpErrorToHuman } from '@/api/axios.ts';
import Button from '@/elements/buttons/Button.tsx';
import Card from '@/elements/data-display/Card.tsx';
import ErrorState from '@/elements/feedback/ErrorState.tsx';
import Spinner from '@/elements/feedback/Spinner.tsx';
import MultiSelect from '@/elements/input/MultiSelect.tsx';
import Stack from '@/elements/layout/Stack.tsx';
import Code from '@/elements/typography/Code.tsx';
import Text from '@/elements/typography/Text.tsx';
import Title from '@/elements/typography/Title.tsx';
import { useGroupedEggOptions } from '@/plugins/useGroupedEggOptions.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import { useTranslations } from '@/providers/TranslationProvider.tsx';
import { getSettings, PACKAGE_NAME, type Settings, updateSettings } from './api.ts';
import translations from './translations.ts';

const PERMISSIONS = [
  ['logs.read', 'settings.read'],
  ['logs.read-ips', 'settings.readIps'],
  ['logs.download', 'settings.download'],
  ['logs.delete', 'settings.delete'],
  ['logs.edit', 'settings.edit'],
] as const;

export default function SettingsPage() {
  const { t } = translations.useTranslations();
  const { t: tPanel } = useTranslations();
  const { addToast } = useToast();
  const { eggOptions, loading } = useGroupedEggOptions();
  const saved = useQuery({ queryKey: ['admin', 'extensions', PACKAGE_NAME, 'settings'], queryFn: getSettings });
  const [settings, setSettings] = useState<Settings | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (saved.data) setSettings(saved.data);
  }, [saved.data]);

  if (saved.isError) return <ErrorState error={httpErrorToHuman(saved.error)} onRetry={saved.refetch} />;
  if (!settings) return <Spinner.Centered />;

  // An egg in both lists would only be confusing, so each list offers what the other one left.
  const optionsWithout = (taken: string[]) =>
    eggOptions.map(({ group, items }) => ({ group, items: items.filter((egg) => !taken.includes(egg.value)) }));

  const save = () => {
    setSaving(true);
    updateSettings(settings)
      .then((settings) => {
        setSettings(settings);
        addToast(t('settings.saved', {}), 'success');
      })
      .catch((error) => addToast(httpErrorToHuman(error), 'error'))
      .finally(() => setSaving(false));
  };

  return (
    <Card>
      <Stack>
        <div>
          <Title order={3}>{t('settings.title', {})}</Title>
          <Text size='sm' c='dimmed'>
            {t('settings.description', {})}
          </Text>
        </div>
        <MultiSelect
          label={t('settings.included', {})}
          description={t('settings.includedDescription', {})}
          placeholder={t('settings.placeholder', {})}
          searchable
          clearable
          loading={loading}
          data={optionsWithout(settings.excluded_eggs)}
          value={settings.included_eggs}
          onChange={(included_eggs) => setSettings({ ...settings, included_eggs })}
        />
        <MultiSelect
          label={t('settings.excluded', {})}
          description={t('settings.excludedDescription', {})}
          placeholder={t('settings.placeholder', {})}
          searchable
          clearable
          loading={loading}
          data={optionsWithout(settings.included_eggs)}
          value={settings.excluded_eggs}
          onChange={(excluded_eggs) => setSettings({ ...settings, excluded_eggs })}
        />
        <div>
          <Text fw={600} size='sm'>
            {t('settings.permissions', {})}
          </Text>
          <Text size='sm' c='dimmed' mb='xs'>
            {t('settings.permissionsDescription', {})}
          </Text>
          <dl className='lectern-permissions'>
            {PERMISSIONS.map(([permission, label]) => (
              <Fragment key={permission}>
                <dt>
                  <Code>{permission}</Code>
                </dt>
                <dd>{t(label, {})}</dd>
              </Fragment>
            ))}
          </dl>
        </div>
        <div>
          <Button loading={saving} onClick={save}>
            {tPanel('common.button.save', {})}
          </Button>
        </div>
      </Stack>
    </Card>
  );
}
