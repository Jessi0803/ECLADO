import React from 'react';
import { PAYMENT_METHODS } from '../../domain/payments.js';
import './PaymentMethodOptions.css';

export default function PaymentMethodOptions({ value, onChange, disabled, allowedMethods }) {
  const options = Object.entries(PAYMENT_METHODS).filter(([key]) => !allowedMethods || allowedMethods.includes(key));
  return (
    <div role="group" aria-label="付款方式">
      <div className="payment-method-heading">付款方式</div>
      <div className="payment-method-options">
        {options.map(([key, method]) => (
          <button key={key} type="button" className="payment-method-option"
            aria-pressed={value === key} disabled={disabled} onClick={() => onChange(key)}>
            <span className="payment-method-indicator" aria-hidden="true" />
            <span>
              <span className="payment-method-name">{method.label}</span>
              <span className="payment-method-description">{method.description}</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
