import React, { memo } from 'react';

import { LoadingSvg } from 'components/Icon/Icon';

// ---------------------------------------------------------------------------
// Unified Button
//
// One component, one variant API:
//   variant: 'primary' | 'secondary' | 'neutral' | 'ghost' | 'danger'
//            | 'unstyled' (default -- legacy generic <Button> behavior)
//   size:    'md' (default) | 'sm' | 'icon'
//
// Legacy dialects (PrimaryButton / SecondaryButton / NeutralButton / SecondButton)
// were migrated to <Button variant="..."> and deleted; IconButton is
// variant="ghost" size="icon".
// ---------------------------------------------------------------------------

// Width class mapping to ensure Tailwind includes these classes
const widthClasses: Record<string, string> = {
  '36': 'w-36',
  '40': 'w-40',
  '44': 'w-44',
  '48': 'w-48',
  '52': 'w-52',
  '56': 'w-56',
  '60': 'w-60',
  '64': 'w-64',
  full: 'w-full',
};

// Memoize loading icons to prevent unnecessary re-renders
const LoadingIconPrimary = memo(
  ({ inherit = false }: { inherit?: boolean }) => (
    <LoadingSvg
      className="w-6 animate-spin"
      style={{ color: inherit ? 'currentColor' : '#4d76b8' }}
    />
  )
);

const LoadingIconForeground = memo(() => (
  <LoadingSvg className="w-5 animate-spin" style={{ color: 'currentColor' }} />
));
// Internal debugging labels are unnecessary in the shipped startup bundle.
if (process.env.NODE_ENV !== 'production') {
  LoadingIconPrimary.displayName = 'LoadingIconPrimary';
  LoadingIconForeground.displayName = 'LoadingIconForeground';
}

export type ButtonVariant =
  | 'danger'
  | 'ghost'
  | 'neutral'
  | 'primary'
  | 'secondary'
  | 'unstyled';

export type ButtonSize = 'icon' | 'md' | 'sm';

export interface IButtonProps {
  'aria-describedby'?: string;
  'aria-label'?: string;
  children?: React.ReactNode;
  /** Extra classes appended after the variant classes. */
  className?: string;
  disabled?: boolean;
  fullWidth?: boolean;
  /** Optional leading icon node (replaces the legacy `action` check/close). */
  icon?: React.ReactNode;
  id?: string;
  loading?: boolean;
  loadingLabel?: string;
  onClick?: () => any;
  size?: ButtonSize;
  type?: 'button' | 'reset' | 'submit';
  /** Legacy escape hatch used by variant="unstyled" call sites. */
  useDefaultWidth?: boolean;
  variant?: ButtonVariant;
  /** Legacy width key ('36'..'64' | 'full'); superseded by fullWidth. */
  width?: string;
}

const sizeClasses: Record<ButtonSize, string> = {
  md: 'h-10 text-sm',
  sm: 'h-8 text-xs',
  icon: 'h-10 w-10 p-0',
};

// Change accent labels and fills atomically: interpolating both colors can
// cross an unreadable midpoint. Keep the existing scale and shadow motion.
const baseStyled =
  'flex justify-center items-center gap-x-2 rounded-full border-2 font-bold tracking-normal leading-4 transition-[transform,box-shadow] duration-200';

const enabledMotion = 'opacity-100 hover:scale-105 active:scale-95';
const raisedMotion = `${enabledMotion} hover:shadow-lg`;
const disabledMotion = 'opacity-60 cursor-not-allowed';

const variantClasses: Record<
  Exclude<ButtonVariant, 'unstyled'>,
  { disabled: string; enabled: string; statics: string }
> = {
  primary: {
    statics: 'border-button-primary bg-button-primary text-bkg-1',
    enabled: `${raisedMotion} cursor-pointer hover:bg-button-primaryhover hover:text-brand-white`,
    disabled: disabledMotion,
  },
  secondary: {
    statics: 'border-button-secondary bg-button-secondary text-bkg-1',
    enabled: `${raisedMotion} hover:bg-button-secondaryhover hover:text-brand-white`,
    disabled: disabledMotion,
  },
  neutral: {
    statics: 'border-button-neutral bg-button-neutral text-bkg-1',
    enabled: `${enabledMotion} hover:shadow-md`,
    disabled: disabledMotion,
  },
  ghost: {
    statics: 'border-button-primary text-brand-white',
    enabled: `${raisedMotion} cursor-pointer hover:bg-button-primaryhover`,
    disabled: disabledMotion,
  },
  danger: {
    statics: 'border-brand-red bg-brand-red text-brand-white',
    enabled: `${raisedMotion} hover:bg-brand-redDark`,
    disabled: disabledMotion,
  },
};

export const Button = React.forwardRef<HTMLButtonElement, IButtonProps>(
  (
    {
      'aria-describedby': ariaDescribedBy,
      'aria-label': ariaLabel,
      children,
      className = '',
      disabled = false,
      fullWidth = false,
      icon,
      id = '',
      loading = false,
      loadingLabel,
      onClick,
      size = 'md',
      type,
      useDefaultWidth = true,
      variant = 'unstyled',
      width = '36',
    },
    ref
  ) => {
    const isBlocked = disabled || loading;
    const accessibleLabel =
      ariaLabel ??
      (loading
        ? loadingLabel ?? (typeof children === 'string' ? children : undefined)
        : undefined);
    const progressLabel = loadingLabel ? (
      <span className="whitespace-nowrap tabular-nums">{loadingLabel}</span>
    ) : (
      <span className="sr-only">{children}</span>
    );

    if (variant === 'unstyled') {
      // Legacy generic button: caller supplies all visual classes.
      return (
        <button
          ref={ref}
          aria-describedby={ariaDescribedBy}
          aria-label={accessibleLabel}
          aria-busy={loading || undefined}
          className={`${className} ${
            useDefaultWidth ? widthClasses[width] || 'w-36' : ''
          } ${
            loading
              ? '!opacity-100 cursor-not-allowed'
              : isBlocked
              ? disabledMotion
              : 'hover:scale-105 active:scale-95'
          } flex justify-center items-center transition-all duration-200`}
          disabled={isBlocked}
          onClick={onClick}
          type={type}
          id={id}
        >
          {loading ? (
            <>
              <span aria-hidden="true">
                <LoadingIconPrimary inherit />
              </span>
              {progressLabel}
            </>
          ) : (
            children
          )}
        </button>
      );
    }

    const palette = variantClasses[variant];
    const widthClass =
      size === 'icon'
        ? ''
        : fullWidth
        ? 'w-full'
        : widthClasses[width] || 'w-36';

    return (
      <button
        ref={ref}
        aria-describedby={ariaDescribedBy}
        aria-label={accessibleLabel}
        aria-busy={loading || undefined}
        className={`${baseStyled} ${sizeClasses[size]} ${widthClass} ${
          palette.statics
        } ${
          isBlocked
            ? loading
              ? 'opacity-100 cursor-not-allowed'
              : palette.disabled
            : palette.enabled
        } ${className}`}
        disabled={isBlocked}
        onClick={onClick}
        type={type}
        id={id}
      >
        {loading ? (
          <>
            <span aria-hidden="true">
              {variant === 'neutral' ? (
                <LoadingIconPrimary />
              ) : (
                <LoadingIconForeground />
              )}
            </span>
            {progressLabel}
          </>
        ) : (
          <>
            {icon}
            {children}
          </>
        )}
      </button>
    );
  }
);
Button.displayName = 'Button';
