import { Suspense } from 'react';
import { AuthForm } from '../login/auth-form';

export default function Page() {
  return (
    <Suspense>
      <AuthForm mode="register" />
    </Suspense>
  );
}
