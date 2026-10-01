import type { ReactNode } from 'react';

import styles from './SubmitButton.module.css';

/**
 * 主操作按钮。
 *
 * 提交中会禁用并显示转圈指示，同时把文案替换为 loadingText，
 * 避免用户重复点击；aria-busy 让屏幕阅读器也能感知。
 */
export function SubmitButton({
  loading = false,
  loadingText,
  children,
  ...rest
}: {
  loading?: boolean;
  loadingText?: string;
  children: ReactNode;
} & Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'className' | 'children'>) {
  return (
    <button
      {...rest}
      type="submit"
      className={styles.button}
      disabled={loading || rest.disabled}
      aria-busy={loading}
    >
      {loading ? (
        <>
          <span className={styles.spinner} aria-hidden="true" />
          <span>{loadingText ?? children}</span>
        </>
      ) : (
        children
      )}
    </button>
  );
}

/** 表单级错误提示条。 */
export function FormAlert({ tone, children }: { tone: 'error' | 'success' | 'info'; children: ReactNode }) {
  return (
    <div className={`${styles.alert} ${styles[`alert_${tone}`]}`} role="alert" aria-live="polite">
      {children}
    </div>
  );
}
