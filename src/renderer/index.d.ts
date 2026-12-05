import {
  historyAPI,
  keyboardAPI,
  notificationsAPI,
  settingsAPI,
  themesAPI,
  loginAPI,
  betterDeezerAPI,
  splashAPI,
} from '../preload';

declare global {
  interface Window {
    renderer: {
      historyAPI: typeof historyAPI;
      settingsAPI: typeof settingsAPI;
      keyboardAPI: typeof keyboardAPI;
      notificationsAPI: typeof notificationsAPI;
      themesAPI: typeof themesAPI;
      loginAPI: typeof loginAPI;
      betterDeezerAPI: typeof betterDeezerAPI;
      splashAPI: typeof splashAPI;
    };
  }

  declare module '*.css';
}
