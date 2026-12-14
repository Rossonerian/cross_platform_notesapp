import { iconSvg, THEMES, type IconName } from '@pebble/themes';
import { useUiStore } from '../state/uiStore';

export interface IconProps {
  name: IconName;
  size?: number;
}

export function Icon({ name, size = 20 }: IconProps) {
  const themeId = useUiStore((s) => s.themeId);
  const svg = iconSvg(THEMES[themeId].iconSet, name, size);

  return (
    <span
      className="pebble-icon"
      aria-hidden="true"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        lineHeight: 0,
      }}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
