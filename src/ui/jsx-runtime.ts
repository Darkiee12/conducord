import { UiNode, normalizeChildren, type FragmentNode, type UiChild } from "#ui/nodes";

export type UiComponent<Props> = (props: Props) => UiNode;

export interface FragmentProps {
  readonly children?: UiChild | ReadonlyArray<UiChild>;
}

export const Fragment = (props: FragmentProps): FragmentNode =>
  UiNode.Fragment({
    children: normalizeChildren(props.children),
  });

export const jsx = <Props>(component: UiComponent<Props>, props: Props): UiNode => component(props);

export const jsxs = <Props>(component: UiComponent<Props>, props: Props): UiNode =>
  component(props);

export declare namespace JSX {
  export type Element = UiNode;

  export interface ElementChildrenAttribute {
    readonly children: object;
  }

  export interface IntrinsicElements {}
}
