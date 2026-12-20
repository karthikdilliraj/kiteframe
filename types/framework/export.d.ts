import type { CreateRouterOptions } from './router.js';
export interface ExportReport {
  pages: string[];
  assets: string[];
  skipped: string[];
  out: string;
}
export function exportApp(options: { root: string; out?: string; base?: string; i18n?: CreateRouterOptions['i18n'] }): Promise<ExportReport>;
