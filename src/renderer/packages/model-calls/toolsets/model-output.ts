import { asRecord, stringField } from '@shared/tools/model-output'

export { asRecord, numberField, stringField } from '@shared/tools/model-output'

type TextToolModelOutput = { type: 'text'; value: string }

type ToolModelOutputOptions = {
  output: unknown
}

type TextModelOutputOptions = {
  emptyFallback?: string
}

const EMPTY_TOOL_OUTPUT_TEXT = '[Tool returned no output.]'

export function toTextModelOutput(format: (output: unknown) => string, options: TextModelOutputOptions = {}) {
  return ({ output }: ToolModelOutputOptions): TextToolModelOutput => {
    const value = format(output)
    return {
      type: 'text',
      value: value.trim() ? value : options.emptyFallback || EMPTY_TOOL_OUTPUT_TEXT,
    }
  }
}

export function contentOrErrorText(output: unknown): string {
  if (typeof output === 'string') return output
  const record = asRecord(output)
  const error = stringField(record, 'error')
  if (error) {
    const errorCode = stringField(record, 'errorCode')
    return errorCode ? `Error code: ${errorCode}\n\nError: ${error}` : `Error: ${error}`
  }
  return stringField(record, 'content') ?? JSON.stringify(output) ?? String(output)
}
