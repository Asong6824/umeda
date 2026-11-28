import { useIsDarkMode } from '@/components/markdown/useIsDarkMode';

/** The workbench reads light/dark from its scope element; colors come from the app's own tokens. */
export function useKosTheme(): 'light' | 'dark' {
  return useIsDarkMode() ? 'dark' : 'light';
}
