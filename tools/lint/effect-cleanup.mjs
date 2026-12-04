// React calls whatever an effect returns as its cleanup. An arrow with an expression body returns that expression,
// so a call that starts returning a value (Chrome 150 made scrollIntoView return a Promise) crashes the page on cleanup.
const EFFECTS = new Set(["useEffect", "useLayoutEffect", "useInsertionEffect"])
const FUNCTIONS = new Set(["ArrowFunctionExpression", "FunctionExpression"])

const hookName = callee => callee.type === "Identifier" ? callee.name : callee.type === "MemberExpression" && !callee.computed ? callee.property.name : null

export default {
    meta: { name: "gge" },
    rules: {
        "effect-body-block": {
            meta: {
                type: "problem",
                messages: { expression: "This effect returns its expression, and React calls whatever an effect returns as its cleanup. Put the body in braces, or return a cleanup function." },
            },
            create(context) {
                return {
                    CallExpression(node) {
                        if (!EFFECTS.has(hookName(node.callee))) return
                        const effect = node.arguments[0]
                        if (effect?.type === "ArrowFunctionExpression" && effect.body.type !== "BlockStatement" && !FUNCTIONS.has(effect.body.type))
                            context.report({ node: effect.body, messageId: "expression" })
                    },
                }
            },
        },
    },
}
