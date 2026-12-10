import { BarChartOutlined } from "@ant-design/icons"
import { Button, ConfigProvider, Drawer, Grid } from "antd"
import { useContext, useRef, useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import type { Figures } from "../dashboard-model.ts"

export function FiguresPill({ figures, children }: { figures: Figures; children: (close: () => void) => ReactNode }) {
    const { t, i18n } = useTranslation("client")
    const phone = !Grid.useBreakpoint().md
    const { direction } = useContext(ConfigProvider.ConfigContext)
    const [open, setOpen] = useState(false)
    const pill = useRef<HTMLButtonElement>(null)
    const number = new Intl.NumberFormat(i18n.language)
    const title = t("dashboard.overview")
    const summary = t("accountCenter.figures", { running: number.format(figures.running), attacks: number.format(figures.attacks) })
    return (
        <>
            <div className="gge-figures-spacer" aria-hidden />
            <div className="gge-figures-dock">
                <Button ref={pill} type="primary" shape={phone ? "circle" : "round"} size="large" className="gge-figures-pill gge-press" icon={<BarChartOutlined aria-hidden />}
                    aria-haspopup="dialog" onClick={() => setOpen(true)}>
                    <span className="gge-sr-only">{title}. </span>
                    <span className={phone ? "gge-sr-only" : undefined}>{summary}</span>
                </Button>
            </div>
            <Drawer open={open} onClose={() => setOpen(false)} title={title} size={phone ? "100%" : 480} placement={direction === "rtl" ? "left" : "right"} rootClassName="gge-figures-drawer"
                afterOpenChange={visible => { if (!visible) pill.current?.focus() }}>
                <div tabIndex={0} role="region" aria-label={title} className="gge-figures-body">{children(() => setOpen(false))}</div>
            </Drawer>
        </>
    )
}
