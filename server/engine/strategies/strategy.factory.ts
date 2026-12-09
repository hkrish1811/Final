import { DisasterProfile } from '../../../shared/types/domain.ts';
import { FloodRoutingStrategy } from './flood.strategy.ts';
import { LandslideRoutingStrategy } from './landslide.strategy.ts';
import type { IRoutingStrategy } from './routing-strategy.interface.ts';

export class DecisionStrategyFactory {
  static create(profile: DisasterProfile): IRoutingStrategy {
    switch (profile) {
      case DisasterProfile.LANDSLIDE:
        return new LandslideRoutingStrategy();
      case DisasterProfile.CYCLONE:
      case DisasterProfile.MONSOON_FLOOD:
        return new FloodRoutingStrategy();
    }
  }
}
