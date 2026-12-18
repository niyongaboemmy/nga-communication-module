import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiGet } from '../../lib/api';
import { appLinkProps } from '../../pwa/ngaLaunch';
import { AppSwitcher } from '../appSwitcher/AppSwitcher';

interface MisSystem {
  system_id?: number | string;
  name: string;
  description?: string | null;
  client_id?: string;
  home_url?: string;
  icon_url?: string;
}

const MIS_HOME = (
  import.meta.env.VITE_MIS_HOME_URL ||
  (import.meta.env.VITE_MIS_LOGIN_URL || '').replace(/\/login\/?$/, '') ||
  'https://mis.amashuri.com'
).replace(/\/+$/, '');

/**
 * Tupo's app switcher: the shared card (components/appSwitcher, the same copy in
 * all four web apps), fed with the person's systems from Amashuri.
 *
 * Tupo's API has no SSO authorize endpoint, so the links go to each app's home
 * page and that app signs the person in by itself.
 */
export const AppsSwitcher: React.FC = () => {
  const navigate = useNavigate();
  const [systems, setSystems] = useState<MisSystem[] | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    apiGet<{ systems: MisSystem[] }>('/api/sso/systems')
      .then((r) => setSystems(r.data?.systems ?? []))
      .catch(() => setSystems([])); // fails open: an Amashuri blip must not break the bar
  }, []);

  const apps = useMemo(() => {
    if (!systems) return [];
    const close = () => setOpen(false);
    return [
      { id: 'mis', name: 'Amashuri', clientId: 'mis', link: appLinkProps(MIS_HOME, close) },
      ...systems
        // Not this app, and not a second entry for Amashuri if the feed lists it.
        .filter((s) => s.client_id !== import.meta.env.VITE_SSO_CLIENT_ID && s.client_id !== 'mis' && !/central mis/i.test(s.name))
        .filter((s) => !!s.home_url)
        .map((s) => ({
          id: String(s.system_id ?? s.name),
          name: s.name,
          description: s.description,
          iconUrl: s.icon_url,
          clientId: s.client_id,
          link: appLinkProps(s.home_url!, close),
        })),
    ];
  }, [systems]);

  return (
    <AppSwitcher
      current="tupo"
      nameOnPhone
      loading={systems === null}
      open={open}
      onOpenChange={setOpen}
      onHome={() => navigate('/app')}
      installLink={appLinkProps(`${MIS_HOME}/apps`)}
      apps={apps}
    />
  );
};
