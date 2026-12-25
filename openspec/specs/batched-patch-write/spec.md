# batched-patch-write Specification

## Purpose

同批 patches(一次 write 调用里的多条 set / merge / remove / move / append)的校验、写回与回显一致性:批内元素发生位移之后,被写的仍然必须是调用方指定的那个元素。

## Requirements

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

### Requirement: 被整体写入覆盖的后续 patch 不重复应用

同批 patches 中,当一条 patch 的写回值是某块数据的全批终值时(整体 set 一个对象或数组、merge、append 新增的元素,以及叶子上的 set 与 merge 的原始值键),其后同批内只改动这块数据内部的 patch SHALL NOT 再单独重放。一端在这块数据内部、另一端在外部的 move SHALL 只重放未被覆盖的那一半。dryRun 预览、工具回显与实际落盘结果 SHALL 一致。

#### Scenario: 整体替换数组后删除一个元素

- **GIVEN** 组件数组为 `[A, B, C]`,同批 patches 为「set `components` 为 `[A, B, C]`」和「remove `components.0`」
- **WHEN** 执行 write
- **THEN** 落盘为 `[B, C]`(修前删掉了两个,落盘为 `[C]`)

#### Scenario: 整体替换数组后重排

- **GIVEN** 组件数组为 `[A, B, C]`,同批 patches 为「set `components` 为 `[A, B, C]`」和「move `components.0` 到 `components.2`」
- **WHEN** 执行 write
- **THEN** 落盘为 `[B, C, A]`(修前挪了两次,落盘为 `[C, A, B]`)

#### Scenario: 整体替换数组后追加

- **GIVEN** 组件数组为 `[A]`,同批 patches 为「set `components` 为 `[A]`」和「append 一个新元素 N 到 `components`」
- **WHEN** 执行 write
- **THEN** 落盘为 `[A, N]`,N 只出现一次

#### Scenario: 整体替换元素后删除其内部一项

- **GIVEN** `sections[0].blocks` 为 `[a, b]`,同批 patches 为「set `sections.0` 为含 `blocks: [a, b]` 的对象」和「remove `sections.0.blocks.0`」
- **WHEN** 执行 write
- **THEN** `sections.0.blocks` 为 `[b]`;其余 section 未被改动(修前落盘为 `[]`)

#### Scenario: 整体替换元素后向其内部数组追加

- **GIVEN** 同上,同批 patches 为「set `sections.0` 为含 `blocks: [a]` 的对象」和「append `{ text: n }` 到 `sections.0.blocks`」
- **WHEN** 执行 write
- **THEN** `sections.0.blocks` 为 `[a, n]`(修前落盘为 `[a, n, n]`)

#### Scenario: 整体替换元素后把外部元素移入

- **GIVEN** `sections[0].blocks` 为 `[a0, b0]`,`sections[1].blocks` 为 `[a1, b1]`,同批 patches 为「set `sections.1` 为含 `blocks: [a1, b1]` 的对象」和「move `sections.0.blocks.0` 到 `sections.1.blocks`」
- **WHEN** 执行 write
- **THEN** `sections.0.blocks` 为 `[b0]`,`sections.1.blocks` 为 `[a1, b1, a0]`(修前 a0 重复,落盘为 `[a1, b1, a0, a0]`)

#### Scenario: 整体替换元素后把其内部元素移出

- **GIVEN** 同上,同批 patches 为「set `sections.0` 为含 `blocks: [a0, b0]` 的对象」和「move `sections.0.blocks.0` 到 `sections.1.blocks`」
- **WHEN** 执行 write
- **THEN** `sections.0.blocks` 为 `[b0]`,`sections.1.blocks` 为 `[a1, b1, a0]`(修前挪错了元素,落盘为 `[a1, b1, b0]`)

#### Scenario: 追加的新元素内部再改动

- **GIVEN** `sections` 有两个元素,同批 patches 为「append `{ name: sN, blocks: [n0, n1] }` 到 `sections`」和「remove `sections.2.blocks.0`」
- **WHEN** 执行 write
- **THEN** 新 section 的 `blocks` 为 `[n1]`(修前落盘为 `[]`)

#### Scenario: 追加的新元素挪位后内部再改动

- **GIVEN** 同上,同批 patches 为「append `{ name: sN, blocks: [n0, n1] }` 到 `sections`」、「move `sections.2` 到 `sections.0`」和「remove `sections.0.blocks.0`」
- **WHEN** 执行 write
- **THEN** `sections` 的第一个元素是 `sN`,其 `blocks` 为 `[n1]`(修前落盘为 `[]`)

#### Scenario: 错位叠加

- **GIVEN** 同上,同批 patches 为「set `sections.1` 为含 `blocks: [a1]` 的对象」、「move `sections.0.blocks.0` 到 `sections.1.blocks`」和「remove `sections.0.blocks.0`」
- **WHEN** 执行 write
- **THEN** `sections.0.blocks` 为 `[]`,`sections.1.blocks` 为 `[a1, a0]`(修前 a0 重复)

#### Scenario: merge 的键之后再追加

- **GIVEN** `sections[0].name` 为 `s0`,同批 patches 为「merge `sections.0` 为 `{ name: n }`」和「append `+x` 到 `sections.0.name`」
- **WHEN** 执行 write
- **THEN** `sections.0.name` 为 `n+x`(修前落盘为 `n+xx`:merge 的键是终值,追加又放了一遍)

#### Scenario: 同一个叶子上连续两次追加

- **GIVEN** `components[0].type` 为 `A`,同批 patches 为「append `+a` 到 `components.0.type`」和「append `+b` 到 `components.0.type`」
- **WHEN** 执行 write
- **THEN** `components.0.type` 为 `A+a+b`(追加只带片段、不带终值,两段各算各的)

#### Scenario: 顺序相反时维持现状

- **GIVEN** 同批 patches 为「remove `components.0`」和「set `components` 为 `[Q]`」(结构性 patch 在前、整体替换在后)
- **WHEN** 执行 write
- **THEN** 落盘为 `[Q]`,与修前一致

#### Scenario: 随机批差分

- **GIVEN** 按固定 seed 随机生成的批次,含整体替换、嵌套数组内部的增删改、跨数组与跨边界的移动、字符串追加、merge
- **WHEN** 对每批先 dryRun 再实际写入
- **THEN** dryRun 返回的终态与落盘相等,并与一份不依赖 SDK 的参考实现的结果相等

### Requirement: 字符串追加按应用时刻的类型判定

同批 patches 中,append 的目标是字符串还是数组 SHALL 以该 patch 应用时刻的类型为准。批内有位移时,字符串拼接后的终值 SHALL 按该叶子此刻所在的位置读取。目标被同批其后的 remove / move 位移时,追加的片段 SHALL 仍落在原来的元素上。

#### Scenario: 字符串追加的目标被其后的删除位移

- **GIVEN** 组件数组为 `[A, B, C]`,同批 patches 为「append `+x` 到 `components.2.type`」和「remove `components.1`」
- **WHEN** 执行 write
- **THEN** 落盘为 `[A, {C, type: C+x}]`(修前:类型按终态原路径现判,字符串追加被当成数组追加,片段静默丢失)

### Requirement: 被同批后面的整体写入覆盖的 patch 不被误拒

set / merge 的目标在批内随后被整体替换或删除时,该条 SHALL 被跳过,SHALL NOT 因原路径在终态上取空而被判为校验失败;落盘 SHALL 与 dryRun 预览一致。

#### Scenario: merge 的目标随后被整体替换

- **GIVEN** `sections` 有两个元素,同批 patches 为「merge `sections.1` 为 `{ name: g }`」和「set `sections` 为 `[{ name: Z, blocks: [z0] }]`」
- **WHEN** 执行 write
- **THEN** 批次被接受,落盘为 `[{ name: Z, blocks: [z0] }]`(修前:merge 的键按原路径从终态读取得空,合法批次被判 `SCHEMA_INVALID`)

### Requirement: dryRun 预览不泄露内部字段

启用 `__pgId` 自动注入的数据槽里,write 的 dryRun 预览 SHALL 与成功回执一样不输出 `__pg*` 内部字段(`__pgId`、`__pgNotes` 等)。

#### Scenario: dryRun 预览不含内部字段

- **GIVEN** `components` 配置了 `__pgId` 注入,某个组件带 `__pgId` 与 `__pgNotes`
- **WHEN** 以 dryRun 执行一次针对该组件的 write
- **THEN** 回执里不出现 `__pgId` 与 `__pgNotes`;真实执行后这两个字段仍在数据里
