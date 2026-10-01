/**
 * 统一再出口 zod。
 *
 * 目的：让 zod 只存在于 packages/shared 一处。
 * 消费方（server / web）从 @orulink/shared 取 zod 与其类型，
 * 从而保证全仓只有**一个** zod 副本与版本，既避免重复安装，
 * 也消除「不同 workspace 各自解析到不同 zod」的隐患。
 */
export { z } from 'zod';
export type { ZodError, ZodType, ZodTypeAny } from 'zod';
