"""Export compact Chinese Wordnet relations; not needed when running the game.

Install wn, download omw-en:2.0 and COW 1.1, then set WN_DATA_DIR to
the directory containing wn.db before running this script.
"""
import json
import os
import re
import sqlite3
from collections import defaultdict
from pathlib import Path

root = Path(__file__).resolve().parent
database = Path(os.environ.get('WN_DATA_DIR', root / '.wn_data')) / 'wn.db'
connection = sqlite3.connect(database)
connection.row_factory = sqlite3.Row
lexicon_id = connection.execute("SELECT rowid FROM lexicons WHERE id = 'cow'").fetchone()
if not lexicon_id:
    raise RuntimeError('Chinese Open Wordnet 1.1 is missing from wn.db')
valid = re.compile(r'[\u3400-\u9fff]{1,8}\Z')

words = defaultdict(set)
verbs = set()
for row in connection.execute('''
    SELECT f.form AS word, e.pos AS pos, s.rowid AS synset_id,
           s.ili_rowid AS ili
    FROM forms f
    JOIN entries e ON e.rowid = f.entry_rowid
    JOIN senses se ON se.entry_rowid = f.entry_rowid
    JOIN synsets s ON s.rowid = se.synset_rowid
    WHERE f.lexicon_rowid = ? AND se.lexicon_rowid = ?
''', (lexicon_id[0], lexicon_id[0])):
    if valid.fullmatch(row['word']):
        words[row['word']].add(row['ili'] or -row['synset_id'])
        if row['pos'] == 'v':
            verbs.add(row['word'])

for line in (root / '.source-data' / 'jieba-dict.txt').open(encoding='utf-8'):
    parts = line.split()
    if len(parts) >= 3 and parts[2].startswith('v') and valid.fullmatch(parts[0]):
        verbs.add(parts[0])

relations = defaultdict(lambda: defaultdict(set))
for row in connection.execute('''
    SELECT source.ili_rowid AS source, target.ili_rowid AS target,
           rt.type AS relation
    FROM synset_relations r
    JOIN synsets source ON source.rowid = r.source_rowid
    JOIN synsets target ON target.rowid = r.target_rowid
    JOIN relation_types rt ON rt.rowid = r.type_rowid
    WHERE source.ili_rowid IS NOT NULL AND target.ili_rowid IS NOT NULL
      AND rt.type IN ('hypernym', 'instance_hypernym', 'antonym',
                      'holo_part', 'mero_part', 'holo_member', 'mero_member',
                      'holo_location', 'mero_location', 'domain_topic',
                      'has_domain_topic', 'domain_region', 'has_domain_region',
                      'causes', 'entails', 'also', 'similar')
'''):
    kind = row['relation']
    if kind in ('hypernym', 'instance_hypernym'):
        kind = 'hypernym'
    elif kind in ('holo_part', 'mero_part', 'holo_member', 'mero_member'):
        kind = 'part'
    elif kind in ('holo_location', 'mero_location', 'domain_topic',
                  'has_domain_topic', 'domain_region', 'has_domain_region',
                  'causes', 'entails', 'also'):
        kind = 'scene'
    relations[row['source']][kind].add(row['target'])
    if kind in ('antonym', 'part', 'scene', 'similar'):
        relations[row['target']][kind].add(row['source'])

for row in connection.execute('''
    SELECT source_syn.ili_rowid AS source, target_syn.ili_rowid AS target
    FROM sense_relations r
    JOIN senses source ON source.rowid = r.source_rowid
    JOIN senses target ON target.rowid = r.target_rowid
    JOIN synsets source_syn ON source_syn.rowid = source.synset_rowid
    JOIN synsets target_syn ON target_syn.rowid = target.synset_rowid
    JOIN relation_types rt ON rt.rowid = r.type_rowid
    WHERE rt.type = 'antonym' AND source_syn.ili_rowid IS NOT NULL
      AND target_syn.ili_rowid IS NOT NULL
'''):
    relations[row['source']]['antonym'].add(row['target'])
    relations[row['target']]['antonym'].add(row['source'])

data = {
    'source': 'Chinese Open Wordnet 1.1 + OMW English 2.0',
    'words': {word: sorted(ids) for word, ids in sorted(words.items())},
    'verbs': sorted(verbs),
    'relations': {
        str(concept): {kind: sorted(targets) for kind, targets in kinds.items()}
        for concept, kinds in relations.items()
    }
}
(root / 'lexicon.json').write_text(json.dumps(data, ensure_ascii=False,
    separators=(',', ':')), encoding='utf-8')
print(len(words), 'words,', len(data['relations']), 'related concepts')
