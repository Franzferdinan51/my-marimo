import type React from 'react';
import { MarimoOrb, type MarimoOrbState } from '../components/MarimoOrb';

/**
 * Avatar renderer plugins (see PLUGINS.md). An avatar plugin is a React
 * component with this exact props contract; the built-in renderer is the orb.
 * Register new renderers here and select one with settings.avatarPluginId.
 */
export interface AvatarRendererProps {
  state: MarimoOrbState;
  inputLevel?: number;
  outputLevel?: number;
  hasDue?: boolean;
  size?: number;
  onClick?: () => void;
  ariaLabel?: string;
}

export type AvatarRenderer = React.ComponentType<AvatarRendererProps>;

const AVATAR_RENDERERS: Record<string, AvatarRenderer> = {
  orb: MarimoOrb
};

export const DEFAULT_AVATAR_PLUGIN_ID = 'orb';

/** Resolve an avatar plugin id to its renderer, falling back to the orb. */
export function getAvatar(id?: string | null): AvatarRenderer {
  if (id && AVATAR_RENDERERS[id]) {
    return AVATAR_RENDERERS[id];
  }
  return AVATAR_RENDERERS[DEFAULT_AVATAR_PLUGIN_ID];
}

export function listAvatars(): Array<{ id: string; renderer: AvatarRenderer }> {
  return Object.entries(AVATAR_RENDERERS).map(([id, renderer]) => ({ id, renderer }));
}
