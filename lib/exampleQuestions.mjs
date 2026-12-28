// The questions offered on the welcome screen. Ours, not a user's: their
// answers may be prepared and kept (lib/savedAnswers.mjs).
export const EXAMPLE_QUESTIONS = [
  'What neurons are involved in visual processing?',
  'Show me images of Kenyon cells',
  'How does the olfactory system work in flies?',
  'Find neurons similar to DA1 using NBLAST',
  'What genes are expressed in the antennal lobe?'
]

// The questions that workshop.virtualflybrain.org gives people to ask. The first
// six are asked by the pages themselves: each session page holds this chat with
// its question in the address, so a class opening the page asks it together.
// Word for word as written there (VirtualFlyBrain/neurofly2026-workshop); each
// answer was read and compared with the workshop's own before it was listed.
// Left out: "Which connectomes have data on the central complex?", which the
// chat does not yet answer well.
export const WORKSHOP_QUESTIONS = [
  'List the individual DA1 lPN neurons in VFB with VFB IDs and datasets.',
  'Which FlyWire neuron is the closest NBLAST match to hemibrain neuron VFB_jrchjtdb? Give both VFB IDs, the score, and whether they are the same cell type.',
  'Show me images of DA1_lPN_R and tell me its neurotransmitter and which brain regions it connects to.',
  'Which neurons are downstream of DA1_lPN_R? List the 10 strongest partners with synapse counts and VFB IDs.',
  'Which neurons have a similar morphology to DA1_lPN_R? Give the top 5 NBLAST matches with scores and which dataset each is from.',
  'What scRNAseq expression data does VFB hold for Kenyon cells? Name the datasets and list the top marker genes with expression levels.',
  'What neuron types are intrinsic to the mushroom body?',
  'Show me instances of Kenyon cell with VFB IDs.',
  'What are the top 5 downstream partners of KCg-m_R?',
  'Which neurons have a similar morphology to KCg-m_R?',
  'What expression data exists for Kenyon cells?',
  'Where do I find DA1 lPN neurons in VFB, and which connectomes have them?',
  'What is DA1 lPN?',
  'Which neurons are downstream of DA1_lPN_R?',
  'Where do Kenyon cells project in the mushroom body?',
  'What are the marker genes for dopaminergic neurons?',
  'Show me all neurons in the antennal lobe with their VFB IDs',
  'What neurons are similar to VFB_jrchjtdb by morphology?'
]
