import { defineModule } from '@/core/module';
import { CredentialService } from './credential.service';

export const credentialModule = defineModule({ services: [CredentialService] });
