import { Grid, Table, type TableProps } from "antd"
import { useRef } from "react"

/** The pinned page header's height, which the table's own header stops under. */
const HEADER_HEIGHT = 64

/**
 * A page's main table. Its header and sideways scrollbar stay on screen while the page scrolls, and another page of rows starts at
 * the top. Pinned columns let go on a phone, where they would leave no room for the rest.
 */
export function AdminTable<T extends object>({ columns, onChange, ...props }: TableProps<T>) {
    const top = useRef<HTMLDivElement>(null)
    const roomy = Grid.useBreakpoint().md
    return (
        <div ref={top} className="gge-admin-table">
            <Table<T> size="middle" tableLayout="auto" sticky={{ offsetHeader: HEADER_HEIGHT }} {...props}
                columns={roomy ? columns : columns?.map(column => ({ ...column, fixed: undefined }))}
                onChange={(pagination, filters, sorter, extra) => {
                    onChange?.(pagination, filters, sorter, extra)
                    if (extra.action === "paginate")
                        top.current?.scrollIntoView({ block: "start" })
                }} />
        </div>
    )
}
