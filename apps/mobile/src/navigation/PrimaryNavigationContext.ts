import { createContext, useContext } from 'react';

export type NavigationLeaveGuard = (leave: () => void) => void;
export const PrimaryNavigationContext = createContext<{
  openMenu(): void;
  persistent: boolean;
  registerLeaveGuard(guard: NavigationLeaveGuard): () => void;
} | null>(null);
export const usePrimaryNavigation = () => useContext(PrimaryNavigationContext);
