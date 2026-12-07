"""Extract Chinese lexical and scene edges from ConceptNet 5.7 assertions.

Source: https://github.com/commonsense/conceptnet5/wiki/Downloads
Output is redistributed under CC BY-SA 4.0; see DATA-SOURCES.md.
"""
import gzip
import json
import re
from collections import defaultdict
from pathlib import Path
from urllib.parse import unquote

root = Path(__file__).resolve().parent
source = root / '.source-data' / 'conceptnet-assertions.csv.gz'
valid = re.compile(r'[\u3400-\u9fff]{1,8}\Z')
relations = {
    'Synonym': 'synonym', 'SimilarTo': 'synonym',
    'Antonym': 'opposite', 'DistinctFrom': 'opposite',
    'IsA': 'hierarchy', 'InstanceOf': 'hierarchy',
    'AtLocation': 'location', 'LocatedNear': 'location',
    'PartOf': 'part', 'HasA': 'part', 'MadeOf': 'part',
    'RelatedTo': 'related', 'UsedFor': 'purpose',
    'CapableOf': 'capable', 'HasProperty': 'property',
    'ReceivesAction': 'receives', 'CreatedBy': 'created',
    'Causes': 'causes', 'Desires': 'desires',
    'HasSubevent': 'subevent', 'HasPrerequisite': 'prerequisite'
}

def word(uri):
    parts = uri.split('/')
    if len(parts) < 4 or parts[1:3] != ['c', 'zh']:
        return None
    value = unquote(parts[3]).replace('_', '')
    return value if valid.fullmatch(value) else None

data = defaultdict(lambda: defaultdict(set))
with gzip.open(source, 'rt', encoding='utf-8') as stream:
    for line in stream:
        parts = line.split('\t', 4)
        if len(parts) < 4:
            continue
        kind = relations.get(parts[1].removeprefix('/r/'))
        if not kind:
            continue
        left, right = word(parts[2]), word(parts[3])
        if not left or not right or left == right:
            continue
        data[left][kind].add(right)
        if kind not in ('hierarchy',):
            data[right][kind].add(left)

output = {word: {kind: sorted(neighbors) for kind, neighbors in kinds.items()}
          for word, kinds in sorted(data.items())}
(root / '.source-data' / 'conceptnet-raw.json').write_text(json.dumps({
    'source': 'ConceptNet 5.7', 'relations': output
}, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
print(len(output), 'words;', sum(len(neighbors) for kinds in output.values()
    for neighbors in kinds.values()), 'relations')
