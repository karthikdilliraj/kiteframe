export interface RootNode {
  type: 'root';
  children: HtmlNode[];
}

export interface ElementNode {
  type: 'element';
  tag: string;
  attrs: { name: string; value: string }[];
  children: HtmlNode[];
  void: boolean;
  selfClosing: boolean;
}

export type HtmlNode = ElementNode
  | { type: 'text'; value: string; raw?: boolean }
  | { type: 'comment' | 'doctype'; value: string };

export function parse(html: string): RootNode;
export function cloneNode<T extends RootNode | HtmlNode>(node: T): T;
export function patch(children: HtmlNode[], scope: object, locals?: object, options?: object): HtmlNode[];
export function serialize(node: RootNode | HtmlNode, options?: { keepDirectives?: boolean }): string;
export function createScope<T extends object = object>(data?: T, parent?: object | null): T;
export function evaluate(expression: string, scope: object, extra?: object): any;
export function makeSandbox<T extends object>(scope: T): T;
export const evalStats: { count: number };
export function clearTemplateCache(): void;
export function compile(template: string): (data?: object) => string;
export function render(template: string, data?: object): string;
export function compileMarkers(template: string): (data?: object) => string;
export function renderMarkers(template: string, data?: object): string;
export function renderToSink(template: string, data: object, sink: { push(chunk: string): unknown }): void;
export function renderToTree(template: string, data?: object): RootNode;
export function renderTree(template: string, data?: object): string;
