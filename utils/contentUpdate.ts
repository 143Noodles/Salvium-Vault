import { Capacitor, registerPlugin } from '@capacitor/core';
import { isNativeAndroid } from './runtime';

export type ContentUpdateStatus = {
  enabled: boolean;
  shellVersion: string;
  contentVersion: string;
};

type ContentUpdatePlugin = {
  getStatus(): Promise<ContentUpdateStatus>;
  checkForUpdates(): Promise<{ ok: boolean; status: string }>;
};

const pluginName = 'ContentUpdate';
const NativeContentUpdate = registerPlugin<ContentUpdatePlugin>(pluginName);

// Signed web content can run in an Android shell that predates the plugin.
export const hasContentUpdatePlugin = (): boolean =>
  isNativeAndroid() && Capacitor.isPluginAvailable(pluginName);

export const getContentUpdateStatus = async (): Promise<ContentUpdateStatus | null> => {
  if (!hasContentUpdatePlugin()) return null;
  return NativeContentUpdate.getStatus();
};

export const checkForContentUpdates = async (): Promise<{ ok: boolean; status: string }> => {
  if (!hasContentUpdatePlugin()) return { ok: false, status: 'unavailable' };
  return NativeContentUpdate.checkForUpdates();
};
