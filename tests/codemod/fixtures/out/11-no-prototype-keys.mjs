// 方法名查表不能撞上原型链:toString / toLocaleString / hasOwnProperty 等不是待改名的接口方法,
// 修前会被当成条目,报出「接收者无法识别,改名为 undefined」的假人工项
export function noise(obj) {
  const a = new Date().toLocaleString()
  const b = obj.toString()
  const c = Object.prototype.hasOwnProperty.call(obj, 'hook')
  return a + b + c
}
