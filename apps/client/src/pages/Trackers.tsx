import { LinkOutlined } from "@ant-design/icons"
import { Alert, Button, Typography } from "antd"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { AppLayout } from "../components/AppLayout.tsx"
import { TRACKERS, browserStorage, readTracker, rememberTracker } from "../trackers.ts"
import "./trackers.css"

/** The choices and the chosen site: in a frame, or for a site that refuses framing, a note and a link that opens it in a new tab. */
export function TrackersView({ selected, onSelect }: { selected: string; onSelect: (id: string) => void }) {
    const { t } = useTranslation("client")
    const tracker = TRACKERS.find(entry => entry.id === selected) ?? TRACKERS[0]!
    const openTab = (
        <Button href={tracker.url} target="_blank" rel="noopener noreferrer" icon={<LinkOutlined />}>
            {t("trackers.openTab", { name: tracker.name })}
        </Button>
    )
    return (
        <div className="gge-trackers">
            <Typography.Paragraph type="secondary" style={{ margin: 0 }}>{t("trackers.intro")}</Typography.Paragraph>
            <div role="group" aria-label={t("trackers.choose")} className="gge-trackers-choices">
                {TRACKERS.map(entry => (
                    <Button key={entry.id} type={entry.id === tracker.id ? "primary" : "default"} aria-pressed={entry.id === tracker.id} onClick={() => onSelect(entry.id)}>
                        {entry.name}
                    </Button>
                ))}
            </div>
            {tracker.framing === "refused" ? (
                <Alert type="info" showIcon title={t("trackers.refused", { name: tracker.name })} action={openTab} />
            ) : (
                <>
                    <iframe key={tracker.id} className="gge-trackers-frame" src={tracker.url} title={t("trackers.frameTitle", { name: tracker.name })}
                        sandbox="allow-scripts allow-same-origin allow-popups" referrerPolicy="no-referrer" />
                    <div className="gge-trackers-blank">
                        <Typography.Text type="secondary">{t("trackers.blank")}</Typography.Text>
                        {openTab}
                    </div>
                </>
            )}
        </div>
    )
}

/** Tracker sites shown inside the app, remembering the last one picked. */
export function Trackers() {
    const { t } = useTranslation("client")
    const [selected, setSelected] = useState(() => readTracker(browserStorage()))
    return (
        <AppLayout activeKey="trackers" title={t("nav.trackers")}>
            <TrackersView selected={selected} onSelect={id => { setSelected(id); rememberTracker(browserStorage(), id) }} />
        </AppLayout>
    )
}
