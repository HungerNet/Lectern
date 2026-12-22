import type { ReactElement } from 'react';
import { faBookOpen } from '@fortawesome/free-solid-svg-icons';
import { Extension, type ExtensionContext } from 'shared';
import Sidebar from '@/elements/navigation/Sidebar.tsx';
import { useServerStore } from '@/stores/server.ts';
import { isAvailable } from './api.ts';
import LogsPage from './LogsPage.tsx';
import SettingsPage from './SettingsPage.tsx';
import translations from './translations.ts';

const PATH = '/lectern';

/** Hides the link on servers that have no Minecraft logs, which the route itself cannot know. */
function OnlyWhenAvailable({ children }: { children: ReactElement }) {
  return useServerStore((state) => isAvailable(state.server)) ? children : null;
}

class Lectern extends Extension {
  public cardConfigurationPage = SettingsPage;

  public initialize(ctx: ExtensionContext): void {
    ctx.extensionRegistry.enterRoutes((routes) =>
      routes
        .addServerRoute({
          name: () => translations.getTranslations().t('title', {}),
          icon: faBookOpen,
          path: PATH,
          element: LogsPage,
          permission: 'logs.read',
        })
        // Logs belong next to the console, not below the settings.
        .addServerRouteInterceptor((routes) => {
          const index = routes.findIndex((route) => route.path === PATH);
          const console = routes.findIndex((route) => route.path === '/');
          if (index > console + 1) routes.splice(console + 1, 0, ...routes.splice(index, 1));
        }),
    );
    ctx.extensionRegistry.enterPermissionIcons((icons) => icons.addServerPermissionIcon('logs', faBookOpen));

    Sidebar.Link.addRenderInterceptor((element, { to }) =>
      to.startsWith('/server/') && to.endsWith(PATH) ? <OnlyWhenAvailable>{element}</OnlyWhenAvailable> : element,
    );
  }
}

export default new Lectern();
