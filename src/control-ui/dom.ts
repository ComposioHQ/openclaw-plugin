import { logos } from './logos.js';
import type { LogoName } from './types.js';

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  ...children: readonly (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.append(...children);
  return node;
}

export function createLogo(name: LogoName): HTMLImageElement {
  const image = el('img');
  image.alt = '';
  image.src = logos[name];
  return image;
}

interface CreateLinkInput {
  readonly label: string;
  readonly href: string;
  readonly external?: boolean;
}

export function createLink({ label, href, external = false }: CreateLinkInput): HTMLAnchorElement {
  const anchor = el('a', label);
  anchor.href = href;
  if (external) {
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
  }
  return anchor;
}
