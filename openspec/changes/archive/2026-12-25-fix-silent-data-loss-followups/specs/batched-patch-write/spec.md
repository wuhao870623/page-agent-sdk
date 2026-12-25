# Spec Delta

## MODIFIED Requirements

### Requirement: 位移后的校验与写回针对目标元素

同批 patches 中,set 或 merge 的目标路径被其后的 remove 或 move 位移时,系统 SHALL 按目标元素的最终位置取值来做 schema 校验和写回,SHALL NOT 按原路径从终态上取值。目标元素在批内随后被删除时,该条 set / merge SHALL 被跳过;目标元素被 move(含移到数组末尾、越界下标、其祖先被 move)时元素仍然存活,其 set / merge SHALL NOT 被跳过。位移判定 SHALL 只作用于数组元素,对象的类数字键 SHALL NOT 被当作下标。校验、dryRun 预览、工具回显与实际落盘结果 SHALL 一致。

#### Scenario: 先改后删

- **GIVEN** 组件数组为 `[a, b, c]`,同批 patches 为「set `components.1.title` 为 X」和「remove `components.0`」
- **WHEN** 执行 write
- **THEN** 落盘为 `[{b, title: X}, c]`:a 已删除,b 的 title 为 X,c 的任何字段未被改动

#### Scenario: 先合并后删

- **GIVEN** 组件数组为 `[a, b, c]`,同批 patches 为「merge `components.1.props` 为 `{k: 1}`」和「remove `components.0`」
- **WHEN** 执行 write
- **THEN** 落盘为 `[{b, props: {k: 1}}, c]`;其余元素不变

#### Scenario: 先改后移

- **GIVEN** 组件数组为 `[a, b, c, d, e]`,同批 patches 为「set `components.2.title` 为 X」和「move `components.0` 到 `components.4`」
- **WHEN** 执行 write
- **THEN** 落盘为 `[b, {c, title: X}, d, e, a]`

#### Scenario: 非法值仍然被拒

- **GIVEN** `components.1.title` 的 schema 为字符串,同批 patches 为「set `components.1.title` 为 123」和「remove `components.0`」
- **WHEN** 执行 write
- **THEN** 返回 `SCHEMA_INVALID`,数据不变

#### Scenario: 目标自身后移

- **GIVEN** 组件数组为 `[a, b, c, d, e]`,同批 patches 为「set `components.1.title` 为 X」和「move `components.1` 到 `components.3`」
- **WHEN** 执行 write
- **THEN** 落盘为 `[a, c, d, {b, title: X}, e]`;除 b 以外没有任何元素的字段被改动

#### Scenario: 目标追加到数组末尾

- **GIVEN** 组件数组为 `[a, b, c]`,同批 patches 为「set `components.1.title` 为 X」和「move `components.1` 到 `components`」
- **WHEN** 执行 write
- **THEN** 落盘为 `[a, c, {b, title: X}]`

#### Scenario: 目标移到越界下标

- **GIVEN** 组件数组为 `[a, b, c]`,`title` 为可选字段,同批 patches 为「set `components.1.title` 为 X」和「move `components.1` 到 `components.9`」
- **WHEN** 执行 write
- **THEN** 不返回 `SCHEMA_INVALID`;落盘为 `[a, c, {b, title: X}]`,b 的 title 字段仍然存在

#### Scenario: 两位数下标的兄弟位移

- **GIVEN** 组件数组为 12 个元素 `[c0 … c11]`,同批 patches 为「set `components.5.title` 为 X」和「move `components.2` 到 `components.10`」
- **WHEN** 执行 write
- **THEN** 落盘顺序为 `[c0, c1, c3, c4, {c5, title: X}, c6, c7, c8, c9, c10, c2, c11]`;c5 以外的元素未被改动

#### Scenario: 两位数的目标下标

- **GIVEN** 组件数组为 13 个元素 `[c0 … c12]`,同批 patches 为「set `components.11.title` 为 X」和「move `components.2` 到 `components.5`」
- **WHEN** 执行 write
- **THEN** 落盘顺序为 `[c0, c1, c3, c4, c5, c2, c6, c7, c8, c9, c10, {c11, title: X}, c12]`;c11 以外的元素未被改动

#### Scenario: 对象的类数字键不位移

- **GIVEN** `counts` 是对象而非数组,键为 `"0"`、`"1"`、`"2"`,同批 patches 为「set `counts.2.v` 为 X」和「remove `counts.0`」
- **WHEN** 执行 write
- **THEN** 落盘为 `counts = {"1": <原值>, "2": {v: X}}`;不返回 `SCHEMA_INVALID`

#### Scenario: 祖先被 move

- **GIVEN** `sections` 为 4 个元素,各含 `blocks` 数组,同批 patches 为「set `sections.1.blocks.0.text` 为 X」和「move `sections.1` 到 `sections.3`」
- **WHEN** 执行 write
- **THEN** `sections.1` 排到末位且其首块文本为 X;其余 section 未被改动

#### Scenario: 位移形态下的非法值仍被拒

- **GIVEN** 组件数组为 `[a, b, c, d, e]`,同批 patches 为「set `components.1.title` 为 123」和「move `components.1` 到 `components.3`」
- **WHEN** 执行 write
- **THEN** 返回 `SCHEMA_INVALID`,数据不变

#### Scenario: 预览与落盘一致

- **GIVEN** 本需求列出的任一批次,以及按固定 seed 随机生成的批次(12 到 14 个元素,含 set / merge / remove / move,move 的目标含下标、数组本身、越界下标)
- **WHEN** 先以 dryRun 执行,再实际执行
- **THEN** dryRun 返回的终态与实际执行后的数据相等;每个元素未被本批写入的字段保持原值

## ADDED Requirements

### Requirement: 新建元素的 __pgId 跟随元素本身

启用 `__pgId` 自动注入的数据槽里,整体 set 替换数组中的已有元素后,该位置的元素 SHALL 继承被替换元素的 `__pgId`;同批随后的 remove / move 位移之后,`__pgId` SHALL 仍跟随该元素,SHALL NOT 按位移后的位置回填给别的元素。批内新增的元素 SHALL 得到新的 `__pgId`,SHALL NOT 继承任何既有或被删元素的 `__pgId`。

#### Scenario: 整体替换后前删

- **GIVEN** `components` 配置了 `__pgId` 注入,数组为 `[{a, id: A}, {b, id: B}, {c, id: C}]`,同批 patches 为「set `components.1` 为 b 的新内容(不含 `__pgId`)」和「remove `components.0`」
- **WHEN** 执行 write
- **THEN** 落盘两个元素:第一个的 `__pgId` 为 B,第二个的 `__pgId` 为 C

#### Scenario: 位移之后整体替换

- **GIVEN** 同上,同批 patches 为「move `components.0` 到 `components`」和「set `components.2` 为 a 的新内容」
- **WHEN** 执行 write
- **THEN** 末位元素的 `__pgId` 为 A;数组内 `__pgId` 不重复

#### Scenario: 追加的新元素不继承被删元素的 id

- **GIVEN** 同上,同批 patches 为「remove `components.2`」和「append 一个新元素到 `components`」
- **WHEN** 执行 write
- **THEN** 新元素的 `__pgId` 不是 A、B、C 中的任何一个

#### Scenario: 追加内容相同的元素也拿新 id

- **GIVEN** 同上,同批 patches 为「append 一个与 a 内容完全相同的元素(不含 `__pgId`)」
- **WHEN** 执行 write
- **THEN** 新元素的 `__pgId` 不等于 A,数组内 `__pgId` 不重复

#### Scenario: 无位移时维持现状

- **GIVEN** 同上,同批只有「set `components.1` 为 b 的新内容」
- **WHEN** 执行 write
- **THEN** 三个元素的 `__pgId` 依次仍为 A、B、C
