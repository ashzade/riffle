/**
 * Phase 6.0: Entity-type routing table (`routeByType`).
 * Maps Wikidata instanceOf QIDs, categories, and topic signals to domain buckets
 * so specialized adapters only run on relevant topics.
 */

import {
  EARTH_SCIENCE_QIDS,
  isArtEntity,
  isPersonEntity,
  isSpaceEntity,
  isTaxonEntity,
} from '../wikidataService.js';
import { TopicProfile } from './types.js';

export type TopicDomain =
  | 'space'
  | 'earth_science'
  | 'taxon'
  | 'art'
  | 'history_culture'
  | 'person'
  | 'place'
  | 'general';

export function routeByType(topic: TopicProfile): Set<TopicDomain> {
  const domains = new Set<TopicDomain>(['general']);
  const text = `${topic.category} ${topic.title} ${topic.instanceOfLabels.join(' ')}`.toLowerCase();

  if (topic.isSpaceTopic || isSpaceEntity(topic.instanceOf, topic.category, topic.title, topic.instanceOfLabels)) {
    domains.add('space');
  }

  if (
    topic.instanceOf.some((q) => EARTH_SCIENCE_QIDS.has(q)) ||
    /\b(volcano|glacier|earthquake|hurricane|tsunami|ocean|trench|climate|atmosphere|geology|river|mountain|reef|aurora)\b/i.test(text)
  ) {
    domains.add('earth_science');
  }

  if (topic.isTaxonTopic || isTaxonEntity(topic.instanceOf, topic.category, topic.title)) {
    domains.add('taxon');
  }

  if (topic.isArtTopic || isArtEntity(topic.instanceOf, topic.category, topic.title)) {
    domains.add('art');
  }

  if (topic.isPersonTopic || isPersonEntity(topic.instanceOf)) {
    domains.add('person');
  }

  if (
    /\b(history|historical|mystery|ancient|war|battle|empire|dynasty|expedition|treaty|monument|archaeolog|civilization|medieval|renaissance|century|museum|archive|invention|discovery|city|town|island|country|palace|cathedral|ruin)\b/i.test(
      text
    ) ||
    domains.has('art') ||
    domains.has('person')
  ) {
    domains.add('history_culture');
  }

  if (
    /\b(city|country|island|mountain|river|lake|sea|peninsula|desert|monument|national park|ruins|ancient city)\b/i.test(
      text
    )
  ) {
    domains.add('place');
  }

  return domains;
}
