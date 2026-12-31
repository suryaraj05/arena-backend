import { Module } from '@nestjs/common';
import { AuthGuard } from './auth.guard';
import { JwtVerifier } from './jwt.verifier';

@Module({
  providers: [JwtVerifier, AuthGuard],
  exports: [JwtVerifier, AuthGuard],
})
export class AuthModule {}
