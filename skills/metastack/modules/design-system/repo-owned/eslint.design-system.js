// The Closed Design System: one token source, the shared components, and no
// styling escape hatch outside them. Each message names what to use instead.
// The components themselves, in COMPONENTS, are where the escape hatches live.
import fs from "node:fs"
import betterTailwindcss from "eslint-plugin-better-tailwindcss"

const TOKENS = "src/index.css"
const COMPONENTS = "src/components/ui"
const IMPORT_FROM = "@/components/ui"

// The native element each shared component replaces, by the component's file name.
const REPLACES = {
  button: "button",
  input: "input",
  textarea: "textarea",
  label: "label",
  select: "select",
  table: "table",
  separator: "hr",
  progress: "progress",
}

const HARDCODED_COLOR = `Hardcoded color: use a theme token from ${TOKENS}, such as var(--primary) in code or bg-primary in a class.`
const COLOR_FUNCTIONS = "rgba?|hsla?|hwb|lab|lch|oklab|oklch|color-mix"
const COLOR_UTILITIES =
  "bg|text|border(?:-[xytrblse])?|ring(?:-offset)?|outline|decoration|divide|fill|stroke|from|via|to|accent|caret|placeholder|shadow|inset-shadow|inset-ring"
const PALETTE =
  "slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|black|white"

const components = fs
  .readdirSync(COMPONENTS)
  .filter((f) => f.endsWith(".tsx"))
  .map((f) => f.slice(0, -".tsx".length))
const pascal = (name) =>
  name.replace(/(^|-)([a-z])/g, (_, __, c) => c.toUpperCase())

const INLINE_STYLE = `Inline style: style it with className and the theme's tokens from ${TOKENS} (bg-card, p-4, rounded-lg), or add a variant to a component in ${COMPONENTS}/.`

const restricted = [
  { selector: "JSXAttribute[name.name='style']", message: INLINE_STYLE },
  { selector: "Property[key.name='style']", message: INLINE_STYLE },
  {
    selector:
      "Literal[value=/^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/]",
    message: HARDCODED_COLOR,
  },
  {
    selector: `Literal[value=/^(?:${COLOR_FUNCTIONS})\\(/]`,
    message: HARDCODED_COLOR,
  },
  {
    selector: `TemplateElement[value.raw=/^(?:#[0-9a-fA-F]{3,8}|(?:${COLOR_FUNCTIONS})\\()/]`,
    message: HARDCODED_COLOR,
  },
  ...components.flatMap((file) => {
    const name = pascal(file)
    const from = `"${IMPORT_FROM}/${file}"`
    const element = REPLACES[file]
    return [
      ...(element
        ? [
            {
              selector: `JSXOpeningElement[name.name='${element}']`,
              message: `One-off <${element}>: use <${name}> from ${from}, adding a variant there if none fits.`,
            },
          ]
        : []),
      {
        selector: `:matches(FunctionDeclaration, ClassDeclaration, VariableDeclarator)[id.name='${name}']`,
        message: `${name} already exists: import it from ${from} instead of writing another.`,
      },
    ]
  }),
]

export default [
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: [`${COMPONENTS}/**`],
    plugins: { "better-tailwindcss": betterTailwindcss },
    settings: { "better-tailwindcss": { entryPoint: TOKENS } },
    rules: {
      "no-restricted-syntax": ["error", ...restricted],
      "better-tailwindcss/no-restricted-classes": [
        "error",
        {
          restrict: [
            {
              pattern: `^(.*:)?!?(${COLOR_UTILITIES})-(?:${PALETTE})(?:-[0-9]+)?(?:/\\S+)?!?$`,
              message: `Hardcoded color: use a theme token from ${TOKENS} instead, such as $2-primary or $2-destructive.`,
            },
            {
              pattern: `^(.*:)?!?(${COLOR_UTILITIES})-\\[(?:color:)?(?:#|(?:${COLOR_FUNCTIONS})\\()`,
              message: `Hardcoded color: use a theme token from ${TOKENS} instead, such as $2-primary or $2-destructive.`,
            },
            {
              pattern:
                "^(.*:)?!?(-?[a-z][a-z0-9-]*)-(?:\\[[^\\]]+\\]|\\(--[^)]+\\))(?:/\\S+)?!?$",
              message: `Arbitrary value: use a step of the theme's scale for $2, or add a token to ${TOKENS} if none fits.`,
            },
            {
              pattern:
                "^(.*:)?!?(-?[a-z][a-z0-9-]*)/(?:\\[[^\\]]+\\]|\\(--[^)]+\\))!?$",
              message: `Arbitrary value: use a step of the theme's scale for $2, or add a token to ${TOKENS} if none fits.`,
            },
            {
              pattern: "^(.*:)?!?\\[[a-z-]+:[^\\]]+\\]!?$",
              message: `Arbitrary property: use a utility on the theme's tokens, or add a token to ${TOKENS} if none fits.`,
            },
          ],
        },
      ],
    },
  },
]
