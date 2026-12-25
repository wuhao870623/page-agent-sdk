# Spec Delta

## ADDED Requirements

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
