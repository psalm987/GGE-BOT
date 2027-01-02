import { useLayoutEffect } from "react"
import { useLocation, useNavigationType } from "react-router"

/** Opens each page at its top. Back and forward are left alone, so the browser returns to where the reader was. */
export function ScrollToTop() {
    const { pathname } = useLocation()
    const type = useNavigationType()
    useLayoutEffect(() => {
        if (type !== "POP")
            window.scrollTo(0, 0)
    }, [pathname, type])
    return null
}
