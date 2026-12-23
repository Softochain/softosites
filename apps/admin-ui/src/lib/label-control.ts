// A settings row's label and its field: gives the first form control among a row's children (looking inside wrappers
// like a flex row) the id the <label htmlFor> points at and the hint's id, so screen readers announce "Measurement ID,
// edit text" rather than an unnamed field, without every row passing ids by hand.
import { Children, cloneElement, isValidElement, type ReactElement, type ReactNode } from 'react'

type ControlProps = { id?: string; 'aria-describedby'?: string; children?: ReactNode }

/** `controls`: the element types that are form fields ('input', 'select', the UI kit's Input…) */
export function labelControl(
  children: ReactNode,
  controls: readonly unknown[],
  id: string,
  describedBy?: string,
): ReactNode {
  let done = false
  const walk = (nodes: ReactNode): ReactNode =>
    Children.map(nodes, (node) => {
      if (done || !isValidElement(node)) return node
      const el = node as ReactElement<ControlProps>
      if (controls.includes(el.type)) {
        done = true
        return cloneElement(el, {
          id: el.props.id ?? id,
          ...(describedBy && !el.props['aria-describedby'] && { 'aria-describedby': describedBy }),
        })
      }
      return el.props.children === undefined ? el : cloneElement(el, {}, walk(el.props.children))
    })
  const out = walk(children)
  return done ? out : children
}
