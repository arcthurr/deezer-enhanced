import { contextBridge, ipcRenderer } from 'electron';
import { HISTORY_GO_BACK, HISTORY_GO_FORWARD } from './common/channels/history';
import {
  SETTINGS_GET,
  SETTINGS_HIDE,
  SETTINGS_RESET,
  SETTINGS_SET_PROPERTY,
  SETTINGS_SHOW,
} from './common/channels/settings';
import { Settings } from './common/types/settings';
import { KEYBOARD_SEND_KEYPRESS } from './common/channels/keyboard';
import { SerializedKeyboardEvent } from './common/types/serializedKeyboardEvent';
import { NOTIFICATIONS_CREATE } from './common/channels/notifications';
import { THEMES_SET_STYLE } from './common/channels/themes';
import {
  LOGIN_IS_LOGGED_IN,
  LOGIN_SET_LOGIN_COOKIE,
  LOGIN_ON_LOGOUT,
  LOGIN_OPEN_PAGE,
  LOGIN_ON_LOGIN,
} from './common/channels/login';
import { LoginType } from './common/types/login';
import {
  BD_GET_STATE,
  BD_OPEN_PANEL,
  BD_SET_FEATURE,
} from './common/channels/better_deezer';
import { SPLASH_HIDE, SPLASH_PROGRESS } from './common/channels/splash';
import { BetterDeezerState } from './common/types/better_deezer';

export const historyAPI = {
  goForward: () => ipcRenderer.send(HISTORY_GO_FORWARD),
  goBack: () => ipcRenderer.send(HISTORY_GO_BACK),
};

export const settingsAPI = {
  getSettings: (): Promise<Settings> => ipcRenderer.invoke(SETTINGS_GET),
  setSettingProperty: <K extends keyof Settings>(key: K, value: Settings[K]) =>
    ipcRenderer.send(SETTINGS_SET_PROPERTY, key, value),
  resetSettings: () => ipcRenderer.send(SETTINGS_RESET),
  onSetProperty: (
    callback: <K extends keyof Settings>(key: K, value: Settings[K]) => void
  ) => {
    ipcRenderer.removeAllListeners(SETTINGS_SET_PROPERTY);
    ipcRenderer.on(SETTINGS_SET_PROPERTY, (_, key, value) =>
      callback(key, value)
    );
  },
  showSettings: () => ipcRenderer.send(SETTINGS_SHOW),
  hideSettings: () => ipcRenderer.send(SETTINGS_HIDE),
};

export const keyboardAPI = {
  sendKeypress: (event: SerializedKeyboardEvent) =>
    ipcRenderer.send(KEYBOARD_SEND_KEYPRESS, event),
};

export const notificationsAPI = {
  onNotificationCreate: (
    callback: (title: string, body: string, icon: string) => void
  ) => {
    ipcRenderer.on(
      NOTIFICATIONS_CREATE,
      (_, title: string, body: string, icon: string) =>
        callback(title, body, icon)
    );
  },
};

export const themesAPI = {
  onStyleChange: (callback: (styles: string) => void) => {
    ipcRenderer.on(THEMES_SET_STYLE, (_, styles) => callback(styles));
  },
};

export const loginAPI = {
  isLoggedIn: (): Promise<boolean> => {
    return ipcRenderer.invoke(LOGIN_IS_LOGGED_IN);
  },
  onLogin: (callback: () => void) => {
    ipcRenderer.removeAllListeners(LOGIN_ON_LOGIN);
    ipcRenderer.on(LOGIN_ON_LOGIN, () => callback());
  },
  onLogout: (callback: () => void) => {
    ipcRenderer.removeAllListeners(LOGIN_ON_LOGOUT);
    ipcRenderer.on(LOGIN_ON_LOGOUT, () => callback());
  },
  openLogin: (loginType: LoginType) => {
    ipcRenderer.send(LOGIN_OPEN_PAGE, loginType);
  },
  setArl: (arl: string) => {
    ipcRenderer.send(LOGIN_SET_LOGIN_COOKIE, arl);
  },
};

export const betterDeezerAPI = {
  getState: (): Promise<BetterDeezerState> => ipcRenderer.invoke(BD_GET_STATE),
  setFeature: (id: string, on: boolean) =>
    ipcRenderer.send(BD_SET_FEATURE, id, on),
  openPanel: () => ipcRenderer.send(BD_OPEN_PANEL),
};

export const splashAPI = {
  onProgress: (callback: (progress: number) => void) => {
    ipcRenderer.removeAllListeners(SPLASH_PROGRESS);
    ipcRenderer.on(SPLASH_PROGRESS, (_, progress: number) =>
      callback(progress)
    );
  },
  onHide: (callback: () => void) => {
    ipcRenderer.removeAllListeners(SPLASH_HIDE);
    ipcRenderer.on(SPLASH_HIDE, () => callback());
  },
};

contextBridge.exposeInMainWorld('renderer', {
  splashAPI,
  historyAPI,
  settingsAPI,
  keyboardAPI,
  notificationsAPI,
  themesAPI,
  loginAPI,
  betterDeezerAPI,
});
