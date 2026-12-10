export const SERDE_TEST_NAMES = Object.freeze([
  'js_serde_empty_and_nested_maps_are_plain_objects',
  'js_serde_map_keys_are_canonical_and_lossless',
  'js_serde_dangerous_string_keys_are_own_data_properties',
  'js_serde_deep_struct_vec_tuple_and_enum_maps_are_intercepted',
  'js_serde_missing_as_null_and_money_strings_are_preserved',
  'js_serde_bare_u64_i64_and_struct_option_none_match_js_contract',
  'js_serde_real_snapshot_tick_batch_and_save_slot_match_json_contract',
]);

export function validateSerdeInventory(count, names) {
  if (!Number.isSafeInteger(count) || count < 1) throw new Error(`serde WASM 返回零测试或非法 count：${String(count)}`);
  if (!Array.isArray(names) || names.some(name => typeof name !== 'string' || name.length === 0)) {
    throw new Error('serde WASM 测试名清单无效');
  }
  if (new Set(names).size !== names.length) throw new Error(`serde WASM 测试名重复：${names.join(', ')}`);
  if (names.length !== count) throw new Error(`serde WASM count 与测试名数量不一致：${count}/${names.length}`);
  const actual = new Set(names);
  const missing = SERDE_TEST_NAMES.filter(name => !actual.has(name));
  if (missing.length > 0) throw new Error(`serde WASM 缺失测试：${missing.join(', ')}`);
  const unexpected = names.filter(name => !SERDE_TEST_NAMES.includes(name));
  if (unexpected.length > 0) throw new Error(`serde WASM 包含未知测试：${unexpected.join(', ')}`);
  if (count !== SERDE_TEST_NAMES.length) throw new Error(`serde WASM 测试数量错误：${count}，期望 ${SERDE_TEST_NAMES.length}`);
  return [...names];
}
