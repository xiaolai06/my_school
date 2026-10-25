import { useCallback, useEffect, useRef, useState } from 'react';

import { ApiRequestError } from './http.js';

/**
 * 统一的异步提交状态机。
 *
 * 三个认证页的提交逻辑高度相似（提交中 / 全局错误 / 字段错误 / 重置），
 * 抽出来避免重复，也保证交互在各页之间一致。
 */
export interface SubmitState {
  submitting: boolean;
  /** 表单级错误（网络失败、服务端错误等） */
  formError: string | null;
  /** 字段级错误，key 为字段名 */
  fieldErrors: Record<string, string>;
}

export interface UseAsyncSubmit<TInput> extends SubmitState {
  submit: (input: TInput) => Promise<void>;
  /** 手动设置表单级错误（例如「验证码已发送」之外的成功提示） */
  setFormError: (message: string | null) => void;
  /** 手动设置字段错误 */
  setFieldErrors: (errors: Record<string, string>) => void;
  reset: () => void;
}

const IDLE: SubmitState = { submitting: false, formError: null, fieldErrors: {} };

export function useAsyncSubmit<TInput>(
  action: (input: TInput, signal: AbortSignal) => Promise<void>,
): UseAsyncSubmit<TInput> {
  const [state, setState] = useState<SubmitState>(IDLE);
  // 防止组件卸载后 setState 造成的内存泄漏与警告。
  // 必须真的有 cleanup 把 alive 置为 false —— 之前这里只有 ref 初始化，
  // 全文没有任何 useEffect，守卫形同虚设，提交中跳转路由照样会 setState。
  const alive = useRef(true);
  const pending = useRef<AbortController | null>(null);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      pending.current?.abort();
    };
  }, []);

  const submit = useCallback(
    async (input: TInput) => {
      if (pending.current || !alive.current) return;
      const controller = new AbortController();
      pending.current = controller;
      setState({ submitting: true, formError: null, fieldErrors: {} });
      try {
        await action(input, controller.signal);
        if (alive.current) setState(IDLE);
      } catch (error) {
        if (!alive.current || controller.signal.aborted) return;
        if (error instanceof ApiRequestError) {
          setState({
            submitting: false,
            formError: error.message,
            fieldErrors: error.fields,
          });
        } else {
          setState({
            submitting: false,
            formError: '发生未知错误，请稍后重试',
            fieldErrors: {},
          });
        }
      } finally {
        if (pending.current === controller) pending.current = null;
      }
    },
    [action],
  );

  const setFormError = useCallback((message: string | null) => {
    setState((prev) => ({ ...prev, formError: message }));
  }, []);

  const setFieldErrors = useCallback((errors: Record<string, string>) => {
    setState((prev) => ({ ...prev, fieldErrors: errors }));
  }, []);

  const reset = useCallback(() => setState(IDLE), []);

  return { ...state, submit, setFormError, setFieldErrors, reset };
}
