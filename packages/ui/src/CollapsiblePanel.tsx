import { DownOutlined } from "@ant-design/icons"
import { useId, useState, type HTMLAttributes, type ReactNode } from "react"

/**
 * A bordered panel whose head opens and closes its body. The body stays mounted while closed, so a form inside it is
 * still there to check and to save. Give `open` and `onOpenChange` to control it, or `defaultOpen` to let it keep its own state.
 * `lead` sits before the toggle, outside it, for a control such as a checkbox that must not toggle the panel.
 * `summary` is the line a closed panel shows under its title.
 */
export function CollapsiblePanel({ title, summary, meta, icon, lead, open, defaultOpen = false, onOpenChange, className, children, ...rest }: Omit<HTMLAttributes<HTMLElement>, "title"> & {
    title: ReactNode
    summary?: ReactNode
    meta?: ReactNode
    icon?: ReactNode
    lead?: ReactNode
    open?: boolean
    defaultOpen?: boolean
    onOpenChange?: (open: boolean) => void
}) {
    const [own, setOwn] = useState(defaultOpen)
    const shown = open ?? own
    const body = useId()
    const toggle = () => { setOwn(!shown); onOpenChange?.(!shown) }
    return (
        <section {...rest} className={["gge-collapse", className].filter(Boolean).join(" ")} data-open={shown ? "" : undefined}>
            <div className="gge-collapse-head">
                {lead}
                <button type="button" className="gge-collapse-toggle" aria-expanded={shown} aria-controls={body} onClick={toggle}>
                    {icon}
                    <span className="gge-collapse-title">
                        <span className="gge-collapse-name">{title}</span>
                        {summary && !shown && <span className="gge-collapse-summary">{summary}</span>}
                    </span>
                    {meta}
                    <DownOutlined aria-hidden className="gge-collapse-chevron" />
                </button>
            </div>
            <div id={body} className="gge-collapse-body" hidden={!shown}>{children}</div>
        </section>
    )
}
