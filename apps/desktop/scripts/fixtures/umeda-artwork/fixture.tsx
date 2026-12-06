import { useState, useSyncExternalStore } from 'react';
import { mountPage } from '../../ui-page/harness';
import { ThemeBrandLockup } from '../../../src/renderer/components/branding/ThemeBrandLockup';
import { LoginBrandStage } from '../../../src/renderer/components/login/LoginBrandStage';
import { BotAvatar } from '../../../src/renderer/features/bots/BotAvatar';
import { BotPortraitPicker } from '../../../src/renderer/features/bots/BotPortraitPicker';
import { themeService } from '../../../src/renderer/themes/theme-service';
import mark from '../../../src/renderer/assets/umeda/mark-avatar-light.png';

const subscribe = (listener: () => void) => themeService.onDidChangeTheme(listener);
const getTheme = () => themeService.getCurrentTheme();
function Artwork({ login }: { login: boolean }) {
  const theme = useSyncExternalStore(subscribe, getTheme);
  const [value, setValue] = useState(mark);
  if (login) return <LoginBrandStage />;
  return <div className="flex min-h-screen flex-col items-center justify-center gap-8 bg-[var(--surface)] p-8">
    <ThemeBrandLockup theme={theme} schemeId="minimal" testId="umeda-brand" />
    <div className="flex items-center gap-6" data-testid="preset-sizes">{['cindy', 'dash', 'lizi'].map(id => <div key={id} className="flex items-center gap-3">{(['xs', 'sm', 'md', 'xl'] as const).map(size => <BotAvatar key={size} bot={{ name: id, avatar: `cindy://avatar/preset/${id}` }} size={size} />)}</div>)}</div>
    <BotPortraitPicker value={value} onChange={setValue} />
    <output data-testid="selected-artwork" className="hidden">{value}</output>
  </div>;
}
mountPage({ host: { localDb: { bots: { chooseAvatarSource: async () => ({ canceled: true }) } } }, render: ctx => <Artwork login={ctx.case === 'login'} /> });
