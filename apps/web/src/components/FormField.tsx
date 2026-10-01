import { useId, useState, type InputHTMLAttributes, type ReactNode } from 'react';

import { IconEye, IconEyeOff } from './Icons.js';
import styles from './FormField.module.css';

/**
 * 表单字段。
 *
 * 无障碍要点：
 *  - label 通过 htmlFor 与输入框关联，并渲染到真正的 <label> 元素
 *  - 错误信息用 aria-describedby 关联到输入框，并设置 aria-invalid
 *  - 仅在实际有错误或提示时展示消息，避免空白行撑高表单
 */

interface FormFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'className' | 'id'> {
  label: string;
  icon?: ReactNode;
  error?: string;
  /** 输入框右侧的额外内容（验证码按钮、忘记密码链接等） */
  addon?: ReactNode;
  hint?: string;
  containerClassName?: string;
  layout?: 'stacked' | 'inline';
}

export function FormField({
  label,
  icon,
  error,
  addon,
  hint,
  containerClassName,
  layout = 'stacked',
  ...inputProps
}: FormFieldProps) {
  const inputId = useId();
  const messageId = `${inputId}-msg`;

  return (
    <div className={`${styles.field} ${containerClassName ?? ''}`} data-layout={layout} data-invalid={error ? 'true' : 'false'}>
      <label className={styles.label} htmlFor={inputId}>
        {label}
        {layout === 'inline' ? <span aria-hidden="true">：</span> : null}
      </label>

      <div className={styles.control}>
        {icon ? <span className={styles.icon}>{icon}</span> : null}
        <input
          {...inputProps}
          id={inputId}
          className={styles.input}
          aria-invalid={error ? 'true' : 'false'}
          aria-describedby={error || hint ? messageId : undefined}
        />
        {addon ? <span className={styles.addon}>{addon}</span> : null}
      </div>

      {error || hint ? (
        <p className={styles.message} id={messageId} role={error ? 'alert' : undefined} aria-live="polite">
          {error ?? hint}
        </p>
      ) : null}
    </div>
  );
}

/** 密码框：带明文切换。label 默认为「密码」，故以可选属性重新声明。 */
type PasswordFieldProps = Omit<FormFieldProps, 'type' | 'label'> & { label?: string };

export function PasswordField({
  label = '密码',
  error,
  hint,
  icon,
  ...inputProps
}: PasswordFieldProps) {
  const [visible, setVisible] = useState(false);

  return (
    <FormField
      {...inputProps}
      label={label}
      type={visible ? 'text' : 'password'}
      error={error}
      hint={hint}
      icon={icon}
      addon={
        <button
          type="button"
          className={styles.iconButton}
          onClick={() => setVisible((prev) => !prev)}
          aria-label={visible ? '隐藏密码' : '显示密码'}
          title={visible ? '隐藏密码' : '显示密码'}
        >
          {visible ? <IconEyeOff size={18} /> : <IconEye size={18} />}
        </button>
      }
    />
  );
}
