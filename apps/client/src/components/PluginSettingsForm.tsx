import { Form } from "antd"
import { useQuery } from "@tanstack/react-query"
import { Fragment, useMemo } from "react"
import { MODULES, type PluginCatalogEntry, type PublicAccount } from "@gge/contracts"
import { orpc } from "../api.ts"
import type { PluginFormValues } from "../plugin-values.ts"
import { AttackCount, AutomationGroups } from "./AutomationGroups.tsx"

export { pluginFormValues, toPluginSettings, type PluginFormValues } from "../plugin-values.ts"

/**
 * The account's plugins as the Automation page's grouped cards. A card's switch writes the plugin's `enabled` field of the form,
 * and each plugin registers its options as one field, so the drawer's own save sends them back unchanged. Each module's options are
 * on its own page, which a card's button leads to for an account that exists. Lives inside a Form whose `plugins` field holds PluginFormValues.
 */
export function PluginSettingsForm({ catalog, account, onOpenModule }: { catalog: PluginCatalogEntry[]; account?: PublicAccount; onOpenModule?: (moduleId: string) => void }) {
    const form = Form.useFormInstance()
    const limit = useQuery(orpc.plugins.attackLimit.queryOptions()).data ?? null
    const problems = useQuery({ ...orpc.accounts.problems.queryOptions({ input: { id: account?.id ?? "" } }), enabled: Boolean(account) })
    const values = (Form.useWatch("plugins") as PluginFormValues | undefined) ?? {}
    const problemPlugins = useMemo(() => new Set(problems.data?.map(problem => problem.plugin)), [problems.data])
    const keys = useMemo(() => MODULES.filter(module => module.status === "live").flatMap(module => module.plugins.filter(key => catalog.some(e => e.key === key && !e.hidden))), [catalog])
    return (
        <div>
            <AttackCount catalog={catalog} values={values} limit={limit} />
            {keys.map(key => (
                <Fragment key={key}>
                    <Form.Item name={["plugins", key, "enabled"]} hidden noStyle />
                    <Form.Item name={["plugins", key, "options"]} hidden noStyle />
                </Fragment>
            ))}
            <AutomationGroups catalog={catalog} values={values} account={account} problems={problemPlugins} attackLimit={limit}
                onToggle={(key, on) => form.setFieldValue(["plugins", key, "enabled"], on)} onOpenModule={account ? onOpenModule : undefined} />
        </div>
    )
}
