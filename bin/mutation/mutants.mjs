// the small changes a mutation run makes. the parser is the one in the
// `typescript` package the type check already uses, so there is no new tool.
import { API } from 'typescript/unstable/sync'
import { createVirtualFileSystem } from 'typescript/unstable/fs'
import { SyntaxKind as Kind } from 'typescript/unstable/ast'
import { isTypeNode } from 'typescript/unstable/ast/is'

const OPERATORS = {
  '===': '!==',
  '!==': '===',
  '==': '!=',
  '!=': '==',
  '<': '<=',
  '<=': '<',
  '>': '>=',
  '>=': '>',
  '+': '-',
  '-': '+',
  '*': '/',
  '/': '*',
  '%': '*',
  '&&': '||',
  '||': '&&',
  '+=': '-=',
  '-=': '+=',
}
const METHODS = { min: 'max', max: 'min', some: 'every', every: 'some' }
const REMOVABLE = new Set([
  Kind.ExpressionStatement,
  Kind.ReturnStatement,
  Kind.ThrowStatement,
  Kind.BreakStatement,
  Kind.ContinueStatement,
])
// code that is gone when the types are stripped, or that names a module
const SKIPPED = new Set([
  Kind.ImportDeclaration,
  Kind.ExportDeclaration,
  Kind.InterfaceDeclaration,
  Kind.TypeAliasDeclaration,
])

const short = text => {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > 70 ? `${flat.slice(0, 67)}...` : flat
}

function mutantsIn(file, source, tree) {
  const found = []
  const lineStarts = [0]
  for (let i = source.indexOf('\n'); i !== -1; i = source.indexOf('\n', i + 1)) lineStarts.push(i + 1)
  const lineOf = at => {
    let low = 0
    let high = lineStarts.length - 1
    while (low < high) {
      const mid = Math.ceil((low + high) / 2)
      if (lineStarts[mid] <= at) low = mid
      else high = mid - 1
    }
    return low + 1
  }
  const startOf = node => node.getStart(tree)
  const textOf = node => source.slice(startOf(node), node.end)

  // replaces [start, end) with `text`; `shown` is the node the change is shown in
  const change = (start, end, text, shown) => {
    const before = source.slice(startOf(shown), shown.end)
    const after = source.slice(startOf(shown), start) + text + source.slice(end, shown.end)
    found.push({
      file,
      line: lineOf(start),
      endLine: lineOf(end - 1),
      start,
      end,
      text,
      change: `\`${short(before)}\` to \`${short(after)}\``,
    })
  }
  const replace = (node, text, shown = node) => change(startOf(node), node.end, text, shown)
  const remove = node => {
    found.push({
      file,
      line: lineOf(startOf(node)),
      endLine: lineOf(node.end - 1),
      start: startOf(node),
      end: node.end,
      text: ';',
      change: `\`${short(textOf(node))}\` removed`,
    })
  }

  const conditions = (node, values) => {
    if (node.kind === Kind.TrueKeyword || node.kind === Kind.FalseKeyword) return
    for (const value of values) replace(node, value)
  }

  const visit = (node, parent) => {
    if (isTypeNode(node) || SKIPPED.has(node.kind)) return
    if (node.modifiers?.some(m => m.kind === Kind.DeclareKeyword)) return
    // a string or number that names a property is not a value
    const isName = parent?.name !== undefined && parent.name.pos === node.pos && parent.name.end === node.end
    // a tag reads the parts of its template: a plain string does not parse there
    const isTagged = parent?.kind === Kind.TaggedTemplateExpression
    if (REMOVABLE.has(node.kind)) remove(node)
    switch (node.kind) {
      case Kind.BinaryExpression: {
        const token = node.operatorToken
        const operator = textOf(token)
        if (operator === '??') replace(node, textOf(node.left))
        else if (Object.hasOwn(OPERATORS, operator)) replace(token, OPERATORS[operator], node)
        break
      }
      case Kind.PrefixUnaryExpression:
        if (node.operator === Kind.ExclamationToken) replace(node, textOf(node.operand))
        break
      case Kind.TrueKeyword:
        replace(node, 'false')
        break
      case Kind.FalseKeyword:
        replace(node, 'true')
        break
      case Kind.NumericLiteral: {
        if (isName) break
        const more = String(Number(textOf(node).replaceAll('_', '')) + 1)
        // as in `5..toString()`: without its own dot, `6.toString` does not parse
        replace(node, source[node.end] === '.' ? `(${more})` : more)
        break
      }
      case Kind.StringLiteral:
      case Kind.NoSubstitutionTemplateLiteral:
        if (!isName && !isTagged) replace(node, node.text === '' ? "'mutated'" : "''")
        break
      case Kind.TemplateExpression:
        if (!isTagged) replace(node, "''")
        break
      case Kind.IfStatement:
        conditions(node.expression, ['true', 'false'])
        break
      case Kind.ConditionalExpression:
        conditions(node.condition, ['true', 'false'])
        break
      // `true` would only make the loop run forever
      case Kind.WhileStatement:
      case Kind.DoStatement:
        conditions(node.expression, ['false'])
        break
      case Kind.ForStatement:
        if (node.condition) conditions(node.condition, ['false'])
        break
      case Kind.CallExpression: {
        const called = node.expression
        if (called.kind !== Kind.PropertyAccessExpression) break
        const method = textOf(called.name)
        if (!Object.hasOwn(METHODS, method)) break
        if ((method === 'min' || method === 'max') && textOf(called.expression) !== 'Math') break
        replace(called.name, METHODS[method], node)
        break
      }
    }
    node.forEachChild(child => {
      visit(child, node)
    })
  }
  visit(tree)
  return found.sort((a, b) => a.start - b.start || a.end - b.end || a.text.localeCompare(b.text))
}

/** every mutant of the sources, `{ path: text }`, in the order of path and place */
export function mutantsOf(sources) {
  const names = Object.keys(sources).sort()
  const files = { '/m/tsconfig.json': JSON.stringify({ compilerOptions: { noLib: true, noResolve: true, types: [] }, files: names }) }
  for (const name of names) files[`/m/${name}`] = sources[name]
  const api = new API({ fs: createVirtualFileSystem(files), cwd: '/m' })
  try {
    const { program } = api.updateSnapshot({ openProjects: ['/m/tsconfig.json'] }).getProject('/m/tsconfig.json')
    return names
      .flatMap(name => mutantsIn(name, sources[name], program.getSourceFile(`/m/${name}`)))
      .map((mutant, id) => ({ id, ...mutant }))
  } finally {
    api.close()
  }
}

export const applyMutant = (source, m) => source.slice(0, m.start) + m.text + source.slice(m.end)
