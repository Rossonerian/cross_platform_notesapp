import type { NoteMeta } from '@pebble/core';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { VaultController } from './controller';

const VaultContext = createContext<VaultController | null>(null);

export interface VaultProviderProps {
  controller: VaultController;
  children: ReactNode;
}

export function VaultProvider({ controller, children }: VaultProviderProps) {
  return <VaultContext.Provider value={controller}>{children}</VaultContext.Provider>;
}

export function useVault(): VaultController {
  const controller = useContext(VaultContext);
  if (controller === null) {
    throw new Error('useVault must be used within a VaultProvider');
  }
  return controller;
}

export function useVaultIndex(): Record<string, NoteMeta> {
  const controller = useVault();
  const [index, setIndex] = useState<Record<string, NoteMeta>>(() => controller.getIndex());

  useEffect(() => {
    setIndex(controller.getIndex());
    return controller.subscribeIndex(setIndex);
  }, [controller]);

  return index;
}
