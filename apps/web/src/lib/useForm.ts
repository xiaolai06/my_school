import { useCallback, useState } from 'react';

import { toFieldErrors, type ZodType } from '@orulink/shared';

/**
 * 认证表单的通用状态与校验逻辑。
 *
 * 登录 / 注册 / 找回密码三个页面的表单形态高度一致：
 *   受控字段 + 「首次提交后才显示错误」+ schema 校验 + 「两次密码一致」跨字段规则。
 * 原本这些逻辑在两个页面里各写了一遍，连错误文案都是硬编码的重复字符串，
 * 因此集中到本文件，避免改文案时漏改。
 */

/** 跨字段规则：两次输入的密码是否一致。 */
export interface ConfirmPasswordRule {
  password: string;
  confirmPassword: string;
  /** 允许调用方覆盖默认文案。 */
  message?: string;
}

const CONFIRM_PASSWORD_MISMATCH = '两次输入的密码不一致';

/**
 * 受控表单状态。
 *
 * `touched` 单独管理而不是直接读 `errors` 是否为空：
 * 否则用户一开始就把所有字段标红，表单会非常嘈杂。
 */
export function useFormState<TValues extends Record<string, unknown>>(initial: TValues) {
  const [values, setValues] = useState<TValues>(initial);
  const [touched, setTouched] = useState(false);

  const setValue = useCallback(
    <K extends keyof TValues>(key: K, value: TValues[K]) => {
      setValues((prev) => ({ ...prev, [key]: value }));
    },
    [],
  );

  return {
    values,
    setValues,
    setValue,
    touched,
    /** 首次提交时调用，之后才展示校验错误 */
    markTouched: useCallback(() => setTouched(true), []),
  };
}

/**
 * 表单校验。
 *
 * 行为与页面内联实现完全一致，不做改变：
 * 「两次密码一致」只在 schema 本身校验通过后才提示 ——
 * 否则密码格式错误时会同时冒出两条错误，反而干扰用户。
 */
export function useFormValidation<TInput>(options: {
  schema: ZodType<TInput>;
  value: TInput;
  touched: boolean;
  confirmPassword?: ConfirmPasswordRule;
}): Record<string, string> {
  const { schema, value, touched, confirmPassword } = options;

  // 刻意不使用 useMemo：
  // 调用方传进来的 value 往往是字面量对象（如 { identifier, code, password }），
  // 每次渲染都是新引用，useMemo 的依赖永远不命中，反而制造「以为缓存了其实没缓存」的错觉。
  // 表单只有三五个字段，safeParse 开销可忽略，每次重算更简单也更不容易出错。
  if (!touched) return {};

  const parsed = schema.safeParse(value);
  const errors: Record<string, string> = parsed.success ? {} : toFieldErrors(parsed.error);

  if (parsed.success && confirmPassword) {
    const { password, confirmPassword: confirm, message } = confirmPassword;
    if (password !== confirm) {
      errors.confirmPassword = message ?? CONFIRM_PASSWORD_MISMATCH;
    }
  }

  return errors;
}
