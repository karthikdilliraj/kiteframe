export interface FineDefinition<State extends object = Record<string, any>> {
  init?: (state: State) => object | void;
  hydrate?: 'markers';
}

export function defineFine<State extends object = Record<string, any>>(name: string, definition: FineDefinition<State>): void;
export function bootFine(): void;
export function mountFine<State extends object>(
  root: Element,
  template: string,
  initialData: State,
  definition?: FineDefinition<State>,
  options?: { hydrate?: 'markers' },
): { state: State; comp: object; dispose(): void };
export function reactive<T>(value: T): T;
export const store: Record<string, any>;
export function effect<T>(fn: () => T): { run(): T | undefined; disposed: boolean };
export function registerMagic(name: string, factory: (ctx: any, extra: any) => unknown): string;
export function listMagics(): string[];
export const fineStats: { evals: number; moves: number; creates: number; removes: number; effects: number };
export function resetFineStats(): void;
