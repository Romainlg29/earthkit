/** Narrows a value's type without a runtime check. Use only where the type is known by construction. */
// oxlint-disable-next-line func-style -- an assertion signature needs a function declaration
export function reinterpretType<Type>(_value: unknown): asserts _value is Type {}
