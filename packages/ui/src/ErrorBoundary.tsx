import { Button, Result } from "antd"
import { Component, type ErrorInfo, type ReactNode } from "react"
import { useTranslation } from "react-i18next"

type Props = { children: ReactNode; resetKey?: unknown }
type State = { crash: { error: unknown } | null; resetKey: unknown }

/** The error's name, message and stack, as one text a player can copy into a report. */
function describe(error: unknown): string {
    if (!(error instanceof Error)) return String(error)
    const head = `${error.name}: ${error.message}`
    return error.stack?.includes(error.message) ? error.stack : [head, error.stack].filter(Boolean).join("\n")
}

function CrashNotice({ error }: { error: unknown }) {
    const { t } = useTranslation("ui")
    return (
        <div role="alert" className="gge-crash">
            <Result status="error" title={t("crash.title")} subTitle={t("crash.body")}
                extra={[
                    <Button key="reload" type="primary" onClick={() => window.location.reload()}>{t("crash.reload")}</Button>,
                    <Button key="home" href="/">{t("crash.home")}</Button>,
                ]}>
                <details className="gge-crash-details">
                    <summary>{t("crash.details")}</summary>
                    <pre tabIndex={0}>{describe(error)}</pre>
                </details>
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
    }

    render() {
        return this.state.crash ? <CrashNotice error={this.state.crash.error} /> : this.props.children
    }
}
