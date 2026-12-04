import { WarningOutlined } from "@ant-design/icons"
import { Button, Popover, Result } from "antd"
import { Component, type ErrorInfo, type ReactNode } from "react"
import { useTranslation } from "react-i18next"

type Props = {
    children: ReactNode
    resetKey?: unknown
    /** A small warning button with the message in a popover, for a slot as tight as the page header. */
    inline?: boolean
}
/** React gives the stack only to componentDidCatch, after the fallback rendered, so it comes a render later. */
type Crash = { error: unknown; componentStack?: string }
type State = { crash: Crash | null; resetKey: unknown }

/** The error's name, message and stack, as one text a player can copy into a report. */
function describe(error: unknown): string {
    if (!(error instanceof Error)) return String(error)
    const head = `${error.name}: ${error.message}`
    return error.stack?.includes(error.message) ? error.stack : [head, error.stack].filter(Boolean).join("\n")
}

function CrashDetails({ crash }: { crash: Crash }) {
    const { t } = useTranslation("ui")
    const where = crash.componentStack?.trim()
    return (
        <details className="gge-crash-details">
            <summary>{t("crash.details")}</summary>
            <pre tabIndex={0}>{describe(crash.error)}{where && `\n\n${t("crash.where")}\n    ${where}`}</pre>
        </details>
    )
}

function CrashNotice({ crash, inline }: { crash: Crash; inline?: boolean }) {
    const { t } = useTranslation("ui")
    const actions = [
        <Button key="reload" type="primary" onClick={() => window.location.reload()}>{t("crash.reload")}</Button>,
        <Button key="home" href="/">{t("crash.home")}</Button>,
    ]
    if (inline)
        return (
            <span role="alert" className="gge-crash-inline">
                <span className="gge-sr-only">{t("crash.title")}</span>
                <Popover trigger="click" title={t("crash.title")} content={
                    <div className="gge-crash-popover">
                        <p>{t("crash.body")}</p>
                        <div className="gge-crash-actions">{actions}</div>
                        <CrashDetails crash={crash} />
                    </div>
                }>
                    <Button type="text" danger icon={<WarningOutlined />} aria-label={t("crash.details")} style={{ height: 44, minWidth: 44 }} />
                </Popover>
            </span>
        )
    return (
        <div role="alert" className="gge-crash">
            <Result status="error" title={t("crash.title")} subTitle={t("crash.body")} extra={actions}>
                <CrashDetails crash={crash} />
            </Result>
        </div>
    )
}

/**
 * Shows a short message with Reload and Go to Overview in place of children that threw while rendering, so a crash
 * never leaves a blank page. A new `resetKey`, such as the address after the player moves on, shows the children again.
 */
export class ErrorBoundary extends Component<Props, State> {
    state: State = { crash: null, resetKey: this.props.resetKey }

    static getDerivedStateFromError(error: unknown): Partial<State> {
        return { crash: { error } }
    }

    static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
        return props.resetKey === state.resetKey ? null : { crash: null, resetKey: props.resetKey }
    }

    componentDidCatch(error: unknown, info: ErrorInfo) {
        console.error("A part of the page crashed and shows a message instead:", error, info.componentStack)
        const componentStack = info.componentStack ?? undefined
        this.setState(({ crash }) => crash?.error === error ? { crash: { error, componentStack } } : null)
    }

    render() {
        return this.state.crash ? <CrashNotice crash={this.state.crash} inline={this.props.inline} /> : this.props.children
    }
}
