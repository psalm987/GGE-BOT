import type { ReactNode } from "react"

/** A table wider than a phone, in a box that scrolls sideways. Nothing in its rows takes focus, so the box does. */
export const ScrollBox = ({ label, children }: { label: string; children: ReactNode }) =>
    <div role="region" tabIndex={0} aria-label={label} style={{ overflowX: "auto" }}>{children}</div>
