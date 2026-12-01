import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';

// Primary buttons are fully rounded pills (design system).
const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 select-none',
  {
    variants: {
      variant: {
        primary: 'rounded-full bg-primary text-primary-fg hover:bg-primary-hover',
        outline: 'rounded-full border border-ink bg-white text-ink hover:bg-surface-muted',
        secondary: 'rounded-full border border-line bg-white text-ink hover:bg-surface-muted',
        ghost: 'rounded-full text-ink hover:bg-surface-muted',
        danger: 'rounded-full bg-danger text-white hover:bg-danger/90',
        'danger-link': 'text-danger underline-offset-4 hover:underline font-semibold',
        link: 'text-ink underline underline-offset-4 hover:text-primary font-semibold',
      },
      size: {
        sm: 'h-9 px-4 text-sm',
        md: 'h-11 px-5 text-sm',
        lg: 'h-12 px-6 text-body',
        icon: 'h-11 w-11 rounded-full',
        none: '',
      },
    },
    defaultVariants: { variant: 'primary', size: 'md' },
  },
);

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  asChild?: boolean;
  loading?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild, loading, disabled, children, ...props }, ref) => {
    const Comp = asChild ? Slot : 'button';
    return (
      <Comp ref={ref} className={cn(buttonVariants({ variant, size }), className)} disabled={disabled || loading}
        aria-busy={loading || undefined} {...props}>
        {asChild ? children : (<>{loading && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}{children}</>)}
      </Comp>
    );
  },
);
Button.displayName = 'Button';
export { buttonVariants };
